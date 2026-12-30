{
  lib,
  stateSettings,
  ...
}:
let
  inherit (stateSettings)
    accountId
    bucket
    cloudflareKey
    openbaoKmsKey
    region
    waybookLocationKey
    ;

  # The GitHub OIDC provider is created once per account by the aws-tf
  # repository; this configuration reuses it and never creates a second one.
  githubOidcUrl = "https://token.actions.githubusercontent.com";
  githubOidcAudience = "sts.amazonaws.com";

  # GitHub environments pin each role to a single workflow context.
  # GitHub's OIDC subject now embeds the owner and repository IDs:
  # repo:<owner>@<ownerId>/<repoName>@<repoId>:environment:<name>. Verified from
  # a live Actions token on this repo; both IDs are stable, so exact matching
  # still pins the trust to this repository and environment.
  repoName = lib.removePrefix "${stateSettings.githubOwner}/" stateSettings.githubRepo;
  planSubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.planEnvironment}";
  applySubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.applyEnvironment}";
  awsPlanSubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.awsPlanEnvironment}";
  awsApplySubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.awsApplyEnvironment}";

  # Role and inline-policy names are stable so the operator and the workflows
  # can refer to them without reading state.
  planRoleName = "NixConfigTofuPlan";
  applyRoleName = "NixConfigTofuApply";
  awsPlanRoleName = "NixConfigAwsTofuPlan";
  awsApplyRoleName = "NixConfigAwsTofuApply";
  inlinePolicyName = "state-access";
  awsResourcesPolicyName = "aws-stacks-access";
  tokenSessionSeconds = 3600;

  # S3 object and bucket ARNs the roles are scoped to.
  bucketArn = "arn:aws:s3:::${bucket}";
  bucketObjectsArn = "${bucketArn}/*";
  stateObjectArn = "${bucketArn}/${cloudflareKey}";
  lockObjectArn = "${stateObjectArn}.tflock";
  openbaoKmsStateArn = "${bucketArn}/${openbaoKmsKey}";
  openbaoKmsLockArn = "${openbaoKmsStateArn}.tflock";
  waybookLocationStateArn = "${bucketArn}/${waybookLocationKey}";
  waybookLocationLockArn = "${waybookLocationStateArn}.tflock";

  # Resource ARNs managed by terranix/aws-openbao-kms.nix and
  # terranix/aws-waybook-location.nix. Keep these aligned with the resource
  # names declared in those modules.
  openbaoIamUserArn = "arn:aws:iam::${accountId}:user/openbao-teeny-unseal";
  openbaoKmsAliasArn = "arn:aws:kms:${region}:${accountId}:alias/openbao-teeny-unseal";
  kmsKeyPatternArn = "arn:aws:kms:${region}:${accountId}:key/*";

  waybookIamUserArn = "arn:aws:iam::${accountId}:user/waybook-location-proxy";
  waybookRoleArn = "arn:aws:iam::${accountId}:role/waybook-location-circuit-breaker";
  waybookLambdaArn = "arn:aws:lambda:${region}:${accountId}:function:waybook-location-circuit-breaker";
  waybookTopicArn = "arn:aws:sns:${region}:${accountId}:waybook-location-circuit-breaker";
  waybookAlarmArn = "arn:aws:cloudwatch:${region}:${accountId}:alarm:waybook-location-circuit-breaker-call-spike";
  waybookBudgetArn = "arn:aws:budgets::${accountId}:budget/waybook-amazon-location-monthly";

  # Retention for superseded state versions and unfinished multipart uploads.
  noncurrentVersionRetentionDays = 90;
  noncurrentVersionsToKeep = 10;
  abortIncompleteUploadDays = 1;
in
{
  terraform.required_providers.aws = {
    source = "hashicorp/aws";
    version = "~> 5.100";
  };

  # The operator applies this configuration with admin credentials; pin the
  # region so those credentials cannot target a different one by mistake.
  provider.aws.region = region;

  data = {
    aws_iam_openid_connect_provider.github = {
      url = githubOidcUrl;
    };

    aws_iam_policy_document = {
      # Trust policy of the plan role: only the cloudflare-plan environment of
      # this repository may assume it through the GitHub OIDC provider.
      plan_trust = {
        statement = [
          {
            sid = "GitHubPlanEnvironment";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];

            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "data.aws_iam_openid_connect_provider.github.arn") ];
              }
            ];

            condition = [
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:sub";
                values = [ planSubject ];
              }
            ];
          }
        ];
      };

      # Trust policy of the apply role: only the cloudflare-apply environment
      # of this repository may assume it through the GitHub OIDC provider.
      apply_trust = {
        statement = [
          {
            sid = "GitHubApplyEnvironment";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];

            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "data.aws_iam_openid_connect_provider.github.arn") ];
              }
            ];

            condition = [
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:sub";
                values = [ applySubject ];
              }
            ];
          }
        ];
      };

      # Plan permissions: read the state and list the bucket, nothing else.
      # The S3 backend resolves workspaces through ListBucket, so init needs
      # it too.
      plan_permissions = {
        statement = [
          {
            sid = "ReadCloudflareState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [ stateObjectArn ];
          }
          {
            sid = "ListStateBucket";
            effect = "Allow";
            actions = [ "s3:ListBucket" ];
            resources = [ bucketArn ];
          }
          {
            sid = "IdentifyCredentials";
            effect = "Allow";
            actions = [ "sts:GetCallerIdentity" ];
            resources = [ "*" ];
          }
        ];
      };

      # Apply permissions: additionally write and delete the state object and
      # its native OpenTofu lockfile sibling so apply can update state and
      # release the lock.
      apply_permissions = {
        statement = [
          {
            sid = "ReadCloudflareState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            # Releasing the S3 lockfile lock reads the lock object before
            # deleting it, so the apply role must be able to read it too.
            resources = [
              stateObjectArn
              lockObjectArn
            ];
          }
          {
            sid = "WriteCloudflareState";
            effect = "Allow";
            actions = [
              "s3:PutObject"
              "s3:DeleteObject"
            ];
            resources = [
              stateObjectArn
              lockObjectArn
            ];
          }
          {
            sid = "ListStateBucket";
            effect = "Allow";
            actions = [ "s3:ListBucket" ];
            resources = [ bucketArn ];
          }
          {
            sid = "IdentifyCredentials";
            effect = "Allow";
            actions = [ "sts:GetCallerIdentity" ];
            resources = [ "*" ];
          }
        ];
      };

      # Trust policy of the AWS plan role: only the aws-plan environment of
      # this repository may assume it through the GitHub OIDC provider.
      aws_plan_trust = {
        statement = [
          {
            sid = "GitHubAwsPlanEnvironment";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];

            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "data.aws_iam_openid_connect_provider.github.arn") ];
              }
            ];

            condition = [
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:sub";
                values = [ awsPlanSubject ];
              }
            ];
          }
        ];
      };

      # Trust policy of the AWS apply role: only the aws-apply environment of
      # this repository may assume it through the GitHub OIDC provider.
      aws_apply_trust = {
        statement = [
          {
            sid = "GitHubAwsApplyEnvironment";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];

            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "data.aws_iam_openid_connect_provider.github.arn") ];
              }
            ];

            condition = [
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringEquals";
                variable = "token.actions.githubusercontent.com:sub";
                values = [ awsApplySubject ];
              }
            ];
          }
        ];
      };

      # AWS plan state permissions: read both AWS stack state objects and list
      # the bucket, nothing else.
      aws_plan_state_permissions = {
        statement = [
          {
            sid = "ReadAwsStacksState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [
              openbaoKmsStateArn
              waybookLocationStateArn
            ];
          }
          {
            sid = "ListStateBucket";
            effect = "Allow";
            actions = [ "s3:ListBucket" ];
            resources = [ bucketArn ];
          }
          {
            sid = "IdentifyCredentials";
            effect = "Allow";
            actions = [ "sts:GetCallerIdentity" ];
            resources = [ "*" ];
          }
        ];
      };

      # AWS plan resource permissions: strictly read-only refresh permissions
      # for every resource in terranix/aws-openbao-kms.nix and
      # terranix/aws-waybook-location.nix. Zero write or mutate actions.
      aws_plan_resource_permissions = {
        statement = [
          {
            sid = "ReadKmsKey";
            effect = "Allow";
            actions = [
              "kms:DescribeKey"
              "kms:GetKeyPolicy"
              "kms:GetKeyRotationStatus"
              "kms:ListResourceTags"
            ];
            resources = [
              kmsKeyPatternArn
              openbaoKmsAliasArn
            ];
          }
          {
            # kms:ListAliases does not support resource-level ARNs in AWS IAM.
            sid = "ListKmsAliases";
            effect = "Allow";
            actions = [ "kms:ListAliases" ];
            resources = [ "*" ];
          }
          {
            sid = "ReadManagedIamUsers";
            effect = "Allow";
            actions = [
              "iam:GetUser"
              "iam:GetUserPolicy"
              "iam:ListAccessKeys"
              "iam:ListUserPolicies"
              "iam:ListUserTags"
            ];
            resources = [
              openbaoIamUserArn
              waybookIamUserArn
            ];
          }
          {
            sid = "ReadCircuitBreakerRole";
            effect = "Allow";
            actions = [
              "iam:GetRole"
              "iam:GetRolePolicy"
              "iam:ListAttachedRolePolicies"
              "iam:ListInstanceProfilesForRole"
              "iam:ListRolePolicies"
              "iam:ListRoleTags"
            ];
            resources = [ waybookRoleArn ];
          }
          {
            sid = "ReadCircuitBreakerLambda";
            effect = "Allow";
            actions = [
              "lambda:GetFunction"
              "lambda:GetFunctionCodeSigningConfig"
              "lambda:GetFunctionConfiguration"
              "lambda:GetPolicy"
              "lambda:ListTags"
              "lambda:ListVersionsByFunction"
            ];
            resources = [ waybookLambdaArn ];
          }
          {
            sid = "ReadCircuitBreakerTopic";
            effect = "Allow";
            actions = [
              "sns:GetSubscriptionAttributes"
              "sns:GetTopicAttributes"
              "sns:ListSubscriptionsByTopic"
              "sns:ListTagsForResource"
            ];
            resources = [
              waybookTopicArn
              "${waybookTopicArn}:*"
            ];
          }
          {
            sid = "ReadWaybookAlarm";
            effect = "Allow";
            actions = [
              "cloudwatch:DescribeAlarms"
              "cloudwatch:ListTagsForResource"
            ];
            resources = [ waybookAlarmArn ];
          }
          {
            sid = "ReadWaybookBudget";
            effect = "Allow";
            actions = [
              "budgets:ListTagsForResource"
              "budgets:ViewBudget"
            ];
            resources = [ waybookBudgetArn ];
          }
        ];
      };

      # AWS apply state permissions: read, write, and delete both AWS stack
      # state objects and their native OpenTofu lockfile siblings.
      aws_apply_state_permissions = {
        statement = [
          {
            sid = "ReadAwsStacksState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [
              openbaoKmsStateArn
              openbaoKmsLockArn
              waybookLocationStateArn
              waybookLocationLockArn
            ];
          }
          {
            sid = "WriteAwsStacksState";
            effect = "Allow";
            actions = [
              "s3:PutObject"
              "s3:DeleteObject"
            ];
            resources = [
              openbaoKmsStateArn
              openbaoKmsLockArn
              waybookLocationStateArn
              waybookLocationLockArn
            ];
          }
          {
            sid = "ListStateBucket";
            effect = "Allow";
            actions = [ "s3:ListBucket" ];
            resources = [ bucketArn ];
          }
          {
            sid = "IdentifyCredentials";
            effect = "Allow";
            actions = [ "sts:GetCallerIdentity" ];
            resources = [ "*" ];
          }
        ];
      };

      # AWS apply resource permissions: scoped read/write/delete permissions for
      # every resource managed by terranix/aws-openbao-kms.nix and
      # terranix/aws-waybook-location.nix.
      aws_apply_resource_permissions = {
        statement = [
          {
            # kms:CreateKey requires Resource "*" in AWS IAM because no key ARN
            # exists until creation completes.
            sid = "CreateKmsKey";
            effect = "Allow";
            actions = [ "kms:CreateKey" ];
            resources = [ "*" ];
          }
          {
            # kms:ListAliases does not support resource-level ARNs in AWS IAM.
            sid = "ListKmsAliases";
            effect = "Allow";
            actions = [ "kms:ListAliases" ];
            resources = [ "*" ];
          }
          {
            # kms:ScheduleKeyDeletion is intentionally omitted: the OpenBao
            # unseal CMK has lifecycle.prevent_destroy = true, so key deletion
            # remains operator break-glass only.
            sid = "ManageKmsKey";
            effect = "Allow";
            actions = [
              "kms:DescribeKey"
              "kms:DisableKey"
              "kms:DisableKeyRotation"
              "kms:EnableKey"
              "kms:EnableKeyRotation"
              "kms:GetKeyPolicy"
              "kms:GetKeyRotationStatus"
              "kms:ListResourceTags"
              "kms:PutKeyPolicy"
              "kms:TagResource"
              "kms:UntagResource"
              "kms:UpdateKeyDescription"
            ];
            resources = [ kmsKeyPatternArn ];
          }
          {
            # AWS KMS evaluates CreateAlias/UpdateAlias against both the alias
            # ARN and the target key ARN.
            sid = "ManageKmsAlias";
            effect = "Allow";
            actions = [
              "kms:CreateAlias"
              "kms:DeleteAlias"
              "kms:UpdateAlias"
            ];
            resources = [
              openbaoKmsAliasArn
              kmsKeyPatternArn
            ];
          }
          {
            sid = "ManageIamUsers";
            effect = "Allow";
            actions = [
              "iam:CreateAccessKey"
              "iam:CreateUser"
              "iam:DeleteAccessKey"
              "iam:DeleteUser"
              "iam:DeleteUserPolicy"
              "iam:GetUser"
              "iam:GetUserPolicy"
              "iam:ListAccessKeys"
              "iam:ListUserPolicies"
              "iam:ListUserTags"
              "iam:PutUserPolicy"
              "iam:TagUser"
              "iam:UntagUser"
              "iam:UpdateAccessKey"
              "iam:UpdateUser"
            ];
            resources = [
              openbaoIamUserArn
              waybookIamUserArn
            ];
          }
          {
            sid = "ManageCircuitBreakerRole";
            effect = "Allow";
            actions = [
              "iam:CreateRole"
              "iam:DeleteRole"
              "iam:DeleteRolePolicy"
              "iam:GetRole"
              "iam:GetRolePolicy"
              "iam:ListAttachedRolePolicies"
              "iam:ListInstanceProfilesForRole"
              "iam:ListRolePolicies"
              "iam:ListRoleTags"
              "iam:PutRolePolicy"
              "iam:TagRole"
              "iam:UntagRole"
              "iam:UpdateAssumeRolePolicy"
              "iam:UpdateRole"
            ];
            resources = [ waybookRoleArn ];
          }
          {
            sid = "PassCircuitBreakerRoleToLambda";
            effect = "Allow";
            actions = [ "iam:PassRole" ];
            resources = [ waybookRoleArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "iam:PassedToService";
                values = [ "lambda.amazonaws.com" ];
              }
            ];
          }
          {
            sid = "ManageCircuitBreakerLambda";
            effect = "Allow";
            actions = [
              "lambda:AddPermission"
              "lambda:CreateFunction"
              "lambda:DeleteFunction"
              "lambda:GetFunction"
              "lambda:GetFunctionCodeSigningConfig"
              "lambda:GetFunctionConfiguration"
              "lambda:GetPolicy"
              "lambda:ListTags"
              "lambda:ListVersionsByFunction"
              "lambda:RemovePermission"
              "lambda:TagResource"
              "lambda:UntagResource"
              "lambda:UpdateFunctionCode"
              "lambda:UpdateFunctionConfiguration"
            ];
            resources = [ waybookLambdaArn ];
          }
          {
            sid = "ManageCircuitBreakerTopic";
            effect = "Allow";
            actions = [
              "sns:CreateTopic"
              "sns:DeleteTopic"
              "sns:GetSubscriptionAttributes"
              "sns:GetTopicAttributes"
              "sns:ListSubscriptionsByTopic"
              "sns:ListTagsForResource"
              "sns:SetSubscriptionAttributes"
              "sns:SetTopicAttributes"
              "sns:Subscribe"
              "sns:TagResource"
              "sns:Unsubscribe"
              "sns:UntagResource"
            ];
            resources = [
              waybookTopicArn
              "${waybookTopicArn}:*"
            ];
          }
          {
            sid = "ManageWaybookAlarm";
            effect = "Allow";
            actions = [
              "cloudwatch:DeleteAlarms"
              "cloudwatch:DescribeAlarms"
              "cloudwatch:ListTagsForResource"
              "cloudwatch:PutMetricAlarm"
              "cloudwatch:TagResource"
              "cloudwatch:UntagResource"
            ];
            resources = [ waybookAlarmArn ];
          }
          {
            sid = "ManageWaybookBudget";
            effect = "Allow";
            actions = [
              "budgets:ListTagsForResource"
              "budgets:ModifyBudget"
              "budgets:TagResource"
              "budgets:UntagResource"
              "budgets:ViewBudget"
            ];
            resources = [ waybookBudgetArn ];
          }
        ];
      };

      # Bucket policy: refuse every request that does not arrive over TLS,
      # which protects state contents and the lockfile from plaintext
      # transport.
      bucket_tls_only = {
        statement = [
          {
            sid = "DenyInsecureTransport";
            effect = "Deny";
            actions = [ "s3:*" ];
            resources = [
              bucketArn
              bucketObjectsArn
            ];

            principals = [
              {
                type = "*";
                identifiers = [ "*" ];
              }
            ];

            condition = [
              {
                test = "Bool";
                variable = "aws:SecureTransport";
                values = [ "false" ];
              }
            ];
          }
        ];
      };
    };
  };

  resource = {
    # State bucket. prevent_destroy keeps a mistaken configuration change
    # from deleting the only copy of the remote state.
    aws_s3_bucket.state = {
      inherit bucket;

      lifecycle.prevent_destroy = true;
    };

    # Versioning keeps prior state revisions so a corrupted write can be
    # rolled back to an earlier object version.
    aws_s3_bucket_versioning.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";

      versioning_configuration = [
        {
          status = "Enabled";
        }
      ];
    };

    # Server-side encryption with an S3-managed key; bucket keys reduce the
    # KMS request volume once the bucket carries many objects.
    aws_s3_bucket_server_side_encryption_configuration.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";

      rule = [
        {
          apply_server_side_encryption_by_default = [
            {
              sse_algorithm = "AES256";
            }
          ];
        }
      ];
    };

    # Block every form of public access; state objects must never be readable
    # without IAM credentials.
    aws_s3_bucket_public_access_block.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";

      block_public_acls = true;
      block_public_policy = true;
      ignore_public_acls = true;
      restrict_public_buckets = true;
    };

    # Enforce bucket-owner ownership so ACLs cannot grant cross-account
    # access.
    aws_s3_bucket_ownership_controls.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";

      rule = [
        {
          object_ownership = "BucketOwnerEnforced";
        }
      ];
    };

    # One rule for all objects: expire old state versions while keeping the
    # ten most recent, and discard abandoned multipart uploads after a day.
    aws_s3_bucket_lifecycle_configuration.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";

      rule = [
        {
          id = "expire-state-history";
          status = "Enabled";

          # An empty filter targets every object in the bucket.
          filter = [ { } ];

          noncurrent_version_expiration = [
            {
              noncurrent_days = noncurrentVersionRetentionDays;
              newer_noncurrent_versions = noncurrentVersionsToKeep;
            }
          ];

          abort_incomplete_multipart_upload = [
            {
              days_after_initiation = abortIncompleteUploadDays;
            }
          ];
        }
      ];
    };

    # Attach the TLS-only policy after public access is blocked so the policy
    # cannot be applied to a temporarily public bucket.
    aws_s3_bucket_policy.state = {
      bucket = lib.tf.ref "aws_s3_bucket.state.id";
      policy = lib.tf.ref "data.aws_iam_policy_document.bucket_tls_only.json";

      depends_on = [ "aws_s3_bucket_public_access_block.state" ];
    };

    aws_iam_role = {
      plan = {
        name = planRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.plan_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      apply = {
        name = applyRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.apply_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      aws_plan = {
        name = awsPlanRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.aws_plan_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      aws_apply = {
        name = awsApplyRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.aws_apply_trust.json";
        max_session_duration = tokenSessionSeconds;
      };
    };

    aws_iam_role_policy = {
      plan = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.plan.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.plan_permissions.json";
      };

      apply = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.apply.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.apply_permissions.json";
      };

      aws_plan_state = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.aws_plan.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.aws_plan_state_permissions.json";
      };

      aws_plan_resources = {
        name = awsResourcesPolicyName;
        role = lib.tf.ref "aws_iam_role.aws_plan.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.aws_plan_resource_permissions.json";
      };

      aws_apply_state = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.aws_apply.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.aws_apply_state_permissions.json";
      };

      aws_apply_resources = {
        name = awsResourcesPolicyName;
        role = lib.tf.ref "aws_iam_role.aws_apply.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.aws_apply_resource_permissions.json";
      };
    };
  };

  # The operator copies these ARNs into the GitHub environment variables
  # AWS_TOFU_ROLE_ARN (cloudflare-plan/apply and aws-plan/apply) and records the
  # bucket name in the flake constants.
  output = {
    tofu_plan_role_arn = {
      value = lib.tf.ref "aws_iam_role.plan.arn";
    };

    tofu_apply_role_arn = {
      value = lib.tf.ref "aws_iam_role.apply.arn";
    };

    aws_tofu_plan_role_arn = {
      value = lib.tf.ref "aws_iam_role.aws_plan.arn";
    };

    aws_tofu_apply_role_arn = {
      value = lib.tf.ref "aws_iam_role.aws_apply.arn";
    };

    tofu_state_bucket = {
      value = lib.tf.ref "aws_s3_bucket.state.bucket";
    };
  };
}
