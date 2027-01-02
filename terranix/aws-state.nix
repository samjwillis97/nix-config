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
    openbaoKey
    openbaoKmsKey
    region
    spindleOidcUrl
    tailscaleKey
    waybookKey
    waybookLocationKey
    ;

  waybookRepoDid = stateSettings.waybookRepoDid or null;
  spindleOidcHost = lib.removePrefix "https://" (lib.removeSuffix "/" spindleOidcUrl);
  waybookPlanRoleName = "WaybookTofuPlan";
  waybookApplyRoleName = "WaybookTofuApply";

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
  tailscalePlanSubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.tailscalePlanEnvironment}";
  tailscaleApplySubject = "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${stateSettings.tailscaleApplyEnvironment}";

  # Role and inline-policy names are stable so the operator and the workflows
  # can refer to them without reading state.
  planRoleName = "NixConfigTofuPlan";
  applyRoleName = "NixConfigTofuApply";
  awsPlanRoleName = "NixConfigAwsTofuPlan";
  awsApplyRoleName = "NixConfigAwsTofuApply";
  tailscalePlanRoleName = "NixConfigTailscaleTofuPlan";
  tailscaleApplyRoleName = "NixConfigTailscaleTofuApply";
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
  openbaoStateArn = "${bucketArn}/${openbaoKey}";
  openbaoLockArn = "${openbaoStateArn}.tflock";
  waybookLocationStateArn = "${bucketArn}/${waybookLocationKey}";
  waybookLocationLockArn = "${waybookLocationStateArn}.tflock";
  tailscaleStateArn = "${bucketArn}/${tailscaleKey}";
  tailscaleLockArn = "${tailscaleStateArn}.tflock";
  waybookStateArn = "${bucketArn}/${waybookKey}";
  waybookLockArn = "${waybookStateArn}.tflock";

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
  waybookLogsArn = "arn:aws:logs:${region}:${accountId}:log-group:/aws/lambda/waybook-location-circuit-breaker:*";
  # Must stay aligned with locationSettings.region in flake.nix.
  geoMapsProviderArn = "arn:aws:geo-maps:${region}::provider/default";
  geoPlacesProviderArn = "arn:aws:geo-places:${region}::provider/default";

  # Managed IAM Permissions Boundaries (SEC-03). Names are deterministic so
  # aws-openbao-kms.nix and aws-waybook-location.nix can reference their ARNs
  # without reading aws-state's state.
  openbaoUnsealBoundaryName = "NixConfigOpenBaoUnsealBoundary";
  openbaoAwsBrokerBoundaryName = "NixConfigOpenBaoAwsBrokerBoundary";
  waybookLocationBoundaryName = "NixConfigWaybookLocationBoundary";
  waybookCircuitBreakerBoundaryName = "NixConfigWaybookCircuitBreakerBoundary";
  openbaoUnsealBoundaryArn = "arn:aws:iam::${accountId}:policy/${openbaoUnsealBoundaryName}";
  waybookLocationBoundaryArn = "arn:aws:iam::${accountId}:policy/${waybookLocationBoundaryName}";
  waybookCircuitBreakerBoundaryArn = "arn:aws:iam::${accountId}:policy/${waybookCircuitBreakerBoundaryName}";

  # OpenBao AWS secrets engine broker user and operator STS roles.
  # openbao-aws-broker has zero direct AWS service permissions; its Permissions
  # Boundary caps it to sts:AssumeRole on the explicit OpenBaoOperator* role
  # ARNs plus self access-key rotation (bao write -f aws/config/rotate-root).
  openbaoAwsBrokerUserName = "openbao-aws-broker";
  openbaoAwsBrokerUserArn = "arn:aws:iam::${accountId}:user/${openbaoAwsBrokerUserName}";
  openbaoOperatorStateRoleName = "OpenBaoOperatorState";
  openbaoOperatorAdminRoleName = "OpenBaoOperatorAdmin";
  openbaoOperatorStateRoleArn = "arn:aws:iam::${accountId}:role/${openbaoOperatorStateRoleName}";
  openbaoOperatorAdminRoleArn = "arn:aws:iam::${accountId}:role/${openbaoOperatorAdminRoleName}";

  # Retention for superseded state versions and unfinished multipart uploads.
  noncurrentVersionRetentionDays = 90;
  noncurrentVersionsToKeep = 10;
  abortIncompleteUploadDays = 1;
in
{
  terraform = {
    required_providers.aws = {
      source = "hashicorp/aws";
      version = "~> 5.100";
    };

    # The state bucket is already bootstrapped. aws-state stores its own state
    # at aws-state/terraform.tfstate in that bucket using operator admin
    # credentials; NONE of the CI roles (NixConfigTofu*, NixConfigAwsTofu*,
    # NixConfigTailscaleTofu*) have access to aws-state/terraform.tfstate. For a
    # day-0 bootstrap on a
    # brand-new AWS account where the bucket does not yet exist, temporarily
    # comment out this backend block, apply to create the bucket, then restore
    # it and run `nix run .#aws-state.init -- -migrate-state`.
    backend.s3 = {
      inherit (stateSettings) bucket region;
      key = stateSettings.awsStateKey;
      encrypt = true;
      use_lockfile = true;
    };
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
      # SEC-04: the `aws-plan` GitHub environment MUST configure a required
      # reviewer so unreviewed PR head code cannot assume NixConfigAwsTofuPlan
      # and read plaintext IAM secret keys from openbao-kms/terraform.tfstate
      # and waybook-location/terraform.tfstate.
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
      # SEC-04: both state files contain plaintext IAM access key secrets
      # (openbao-kms/terraform.tfstate and waybook-location/terraform.tfstate),
      # so the `aws-plan` GitHub environment MUST configure a required reviewer
      # to prevent unreviewed PR head code from obtaining s3:GetObject access.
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
      #
      # Security notes:
      # - Permissions Boundaries (SEC-03) cap every IAM user/role created or
      #   bounded by this role; iam:DeleteUserPermissionsBoundary and
      #   iam:DeleteRolePermissionsBoundary are intentionally omitted.
      # - KMS mutation actions are restricted by ManagedBy = "nix-config" tags
      #   (SEC-08); kms:ScheduleKeyDeletion is omitted (prevent_destroy = true).
      # - Both openbao-teeny-unseal and waybook-location-proxy access keys are
      #   managed in Terranix (SEC-04 mitigated by requiring a reviewer on the
      #   `aws-plan` GitHub environment so unreviewed PR code cannot assume
      #   NixConfigAwsTofuPlan and read IAM secret keys from S3 state).
      aws_apply_resource_permissions = {
        statement = [
          {
            # kms:CreateKey requires Resource "*" in AWS IAM because no key ARN
            # exists until creation completes. Enforce ManagedBy tag at creation
            # time so ManageKmsKey can only ever touch nix-config-owned keys.
            sid = "CreateKmsKey";
            effect = "Allow";
            actions = [ "kms:CreateKey" ];
            resources = [ "*" ];

            condition = [
              {
                test = "StringEquals";
                variable = "aws:RequestTag/ManagedBy";
                values = [ "nix-config" ];
              }
            ];
          }
          {
            # AWS evaluates kms:TagResource against "*" when tags are supplied
            # in kms:CreateKey; restrict allowed keys and require ManagedBy.
            sid = "TagNewKmsKey";
            effect = "Allow";
            actions = [ "kms:TagResource" ];
            resources = [ "*" ];

            condition = [
              {
                test = "StringEquals";
                variable = "aws:RequestTag/ManagedBy";
                values = [ "nix-config" ];
              }
              {
                test = "ForAllValues:StringEquals";
                variable = "aws:TagKeys";
                values = [
                  "ManagedBy"
                  "Stack"
                ];
              }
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
            sid = "ReadKmsKey";
            effect = "Allow";
            actions = [
              "kms:DescribeKey"
              "kms:GetKeyPolicy"
              "kms:GetKeyRotationStatus"
              "kms:ListResourceTags"
            ];
            resources = [ kmsKeyPatternArn ];
          }
          {
            # kms:ScheduleKeyDeletion is intentionally omitted: the OpenBao
            # unseal CMK has lifecycle.prevent_destroy = true, so key deletion
            # remains operator break-glass only.
            sid = "ManageKmsKey";
            effect = "Allow";
            actions = [
              "kms:DisableKey"
              "kms:DisableKeyRotation"
              "kms:EnableKey"
              "kms:EnableKeyRotation"
              "kms:PutKeyPolicy"
              "kms:TagResource"
              "kms:UntagResource"
              "kms:UpdateKeyDescription"
            ];
            resources = [ kmsKeyPatternArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "aws:ResourceTag/ManagedBy";
                values = [ "nix-config" ];
              }
            ];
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
            # iam:DeleteUserPermissionsBoundary is omitted (SEC-03). Access key
            # secrets written to S3 state by both stacks are gated by requiring
            # a reviewer on the `aws-plan` GitHub environment (SEC-04).
            sid = "ManageIamUsers";
            effect = "Allow";
            actions = [
              "iam:CreateAccessKey"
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
            sid = "BoundOpenBaoUser";
            effect = "Allow";
            actions = [
              "iam:CreateUser"
              "iam:PutUserPermissionsBoundary"
            ];
            resources = [ openbaoIamUserArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "iam:PermissionsBoundary";
                values = [ openbaoUnsealBoundaryArn ];
              }
            ];
          }
          {
            sid = "BoundWaybookUser";
            effect = "Allow";
            actions = [
              "iam:CreateUser"
              "iam:PutUserPermissionsBoundary"
            ];
            resources = [ waybookIamUserArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "iam:PermissionsBoundary";
                values = [ waybookLocationBoundaryArn ];
              }
            ];
          }
          {
            # iam:DeleteRolePermissionsBoundary is intentionally omitted (SEC-03).
            sid = "ManageCircuitBreakerRole";
            effect = "Allow";
            actions = [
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
            sid = "BoundCircuitBreakerRole";
            effect = "Allow";
            actions = [
              "iam:CreateRole"
              "iam:PutRolePermissionsBoundary"
            ];
            resources = [ waybookRoleArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "iam:PermissionsBoundary";
                values = [ waybookCircuitBreakerBoundaryArn ];
              }
            ];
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

      # Trust policy of the Tailscale plan role: only the tailscale-plan
      # environment of this repository may assume it through the GitHub OIDC
      # provider.
      tailscale_plan_trust = {
        statement = [
          {
            sid = "GitHubTailscalePlanEnvironment";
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
                values = [ tailscalePlanSubject ];
              }
            ];
          }
        ];
      };

      # Trust policy of the Tailscale apply role: only the tailscale-apply
      # environment of this repository may assume it through the GitHub OIDC
      # provider.
      tailscale_apply_trust = {
        statement = [
          {
            sid = "GitHubTailscaleApplyEnvironment";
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
                values = [ tailscaleApplySubject ];
              }
            ];
          }
        ];
      };

      # Tailscale plan permissions: read the Tailscale state object and list
      # the bucket, nothing else.
      tailscale_plan_permissions = {
        statement = [
          {
            sid = "ReadTailscaleState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [ tailscaleStateArn ];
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

      # Tailscale apply permissions: read, write, and delete the Tailscale
      # state object and its native OpenTofu lockfile sibling.
      tailscale_apply_permissions = {
        statement = [
          {
            sid = "ReadTailscaleState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [
              tailscaleStateArn
              tailscaleLockArn
            ];
          }
          {
            sid = "WriteTailscaleState";
            effect = "Allow";
            actions = [
              "s3:PutObject"
              "s3:DeleteObject"
            ];
            resources = [
              tailscaleStateArn
              tailscaleLockArn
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

      # Permissions Boundary for openbao-teeny-unseal (SEC-03, SEC-08): caps
      # effective permissions to Encrypt/Decrypt/DescribeKey on KMS keys tagged
      # ManagedBy = "nix-config".
      openbao_unseal_boundary = {
        statement = [
          {
            sid = "OpenBaoKmsAutoUnsealBoundary";
            effect = "Allow";
            actions = [
              "kms:Encrypt"
              "kms:Decrypt"
              "kms:DescribeKey"
            ];
            resources = [ kmsKeyPatternArn ];

            condition = [
              {
                test = "StringEquals";
                variable = "aws:ResourceTag/ManagedBy";
                values = [ "nix-config" ];
              }
            ];
          }
        ];
      };

      # Permissions Boundary and inline policy for openbao-aws-broker:
      # strictly caps the OpenBao AWS secrets engine to assuming explicit
      # OpenBaoOperator* roles and rotating its own access keys.
      openbao_aws_broker_boundary = {
        statement = [
          {
            sid = "AssumeOpenBaoOperatorRoles";
            effect = "Allow";
            actions = [ "sts:AssumeRole" ];
            resources = [
              openbaoOperatorStateRoleArn
              openbaoOperatorAdminRoleArn
            ];
          }
          {
            sid = "RotateOwnAccessKeys";
            effect = "Allow";
            actions = [
              "iam:CreateAccessKey"
              "iam:DeleteAccessKey"
              "iam:GetUser"
              "iam:ListAccessKeys"
            ];
            resources = [ openbaoAwsBrokerUserArn ];
          }
        ];
      };

      # Trust policy shared by AWS IAM roles brokered by OpenBao's AWS secrets
      # engine. Only openbao-aws-broker may assume these roles.
      openbao_broker_trust = {
        statement = [
          {
            sid = "OpenBaoAwsBrokerAssumeRole";
            effect = "Allow";
            actions = [ "sts:AssumeRole" ];

            principals = [
              {
                type = "AWS";
                identifiers = [ (lib.tf.ref "aws_iam_user.openbao_aws_broker.arn") ];
              }
            ];
          }
        ];
      };

      # Least-privilege S3 state permissions for OpenBaoOperatorState:
      # read/write every non-bootstrap OpenTofu state key and lockfile (notably
      # excluding aws-state/terraform.tfstate).
      openbao_operator_state_permissions = {
        statement = [
          {
            sid = "ReadWriteOperatorStates";
            effect = "Allow";
            actions = [
              "s3:GetObject"
              "s3:PutObject"
              "s3:DeleteObject"
            ];
            resources = [
              openbaoStateArn
              openbaoLockArn
              stateObjectArn
              lockObjectArn
              tailscaleStateArn
              tailscaleLockArn
              openbaoKmsStateArn
              openbaoKmsLockArn
              waybookStateArn
              waybookLockArn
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

      # Permissions Boundary for waybook-location-proxy (SEC-03): mirrors the
      # exact Amazon Location v2 actions in terranix/aws-waybook-location.nix.
      waybook_location_boundary = {
        statement = [
          {
            sid = "WaybookGeoMapsBoundary";
            effect = "Allow";
            actions = [
              "geo-maps:GetStyleDescriptor"
              "geo-maps:GetTile"
              "geo-maps:GetGlyphs"
              "geo-maps:GetSprites"
            ];
            resources = [ geoMapsProviderArn ];
          }
          {
            sid = "WaybookGeoPlacesBoundary";
            effect = "Allow";
            actions = [
              "geo-places:SearchText"
              "geo-places:GetPlace"
            ];
            resources = [ geoPlacesProviderArn ];
          }
        ];
      };

      # Permissions Boundary for the waybook-location-circuit-breaker role
      # (SEC-03, SEC-20): caps effective permissions to applying the emergency
      # deny policy on waybook-location-proxy and writing its Lambda logs.
      waybook_circuit_breaker_boundary = {
        statement = [
          {
            sid = "AttachEmergencyDenyBoundary";
            effect = "Allow";
            actions = [ "iam:PutUserPolicy" ];
            resources = [ waybookIamUserArn ];
          }
          {
            sid = "WriteLambdaLogsBoundary";
            effect = "Allow";
            actions = [
              "logs:CreateLogGroup"
              "logs:CreateLogStream"
              "logs:PutLogEvents"
            ];
            resources = [ waybookLogsArn ];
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
    }
    // lib.optionalAttrs (waybookRepoDid != null) {
      waybook_plan_trust = {
        statement = [
          {
            sid = "SpindleWaybookPlan";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];
            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "aws_iam_openid_connect_provider.spindle.arn") ];
              }
            ];
            condition = [
              {
                test = "StringEquals";
                variable = "${spindleOidcHost}:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringLike";
                variable = "${spindleOidcHost}:sub";
                values = [ "${waybookRepoDid}:*" ];
              }
            ];
          }
        ];
      };

      waybook_apply_trust = {
        statement = [
          {
            sid = "SpindleWaybookApplyMain";
            effect = "Allow";
            actions = [ "sts:AssumeRoleWithWebIdentity" ];
            principals = [
              {
                type = "Federated";
                identifiers = [ (lib.tf.ref "aws_iam_openid_connect_provider.spindle.arn") ];
              }
            ];
            condition = [
              {
                test = "StringEquals";
                variable = "${spindleOidcHost}:aud";
                values = [ githubOidcAudience ];
              }
              {
                test = "StringEquals";
                variable = "${spindleOidcHost}:sub";
                values = [ "${waybookRepoDid}:refs/heads/main" ];
              }
            ];
          }
        ];
      };

      waybook_plan_permissions = {
        statement = [
          {
            sid = "ReadWaybookState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [
              waybookStateArn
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

      waybook_apply_permissions = {
        statement = [
          {
            sid = "ReadWaybookState";
            effect = "Allow";
            actions = [ "s3:GetObject" ];
            resources = [
              waybookStateArn
              waybookLockArn
              waybookLocationStateArn
              waybookLocationLockArn
            ];
          }
          {
            sid = "WriteWaybookState";
            effect = "Allow";
            actions = [
              "s3:PutObject"
              "s3:DeleteObject"
            ];
            resources = [
              waybookStateArn
              waybookLockArn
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

    # Self-hosted Tangled Spindle OIDC provider on personal-desktop.
    aws_iam_openid_connect_provider.spindle = {
      url = spindleOidcUrl;
      client_id_list = [ githubOidcAudience ];
    };

    aws_iam_policy = {
      openbao_unseal_boundary = {
        name = openbaoUnsealBoundaryName;
        description = "Permissions boundary capping openbao-teeny-unseal to nix-config KMS auto-unseal actions.";
        policy = lib.tf.ref "data.aws_iam_policy_document.openbao_unseal_boundary.json";
      };

      openbao_aws_broker_boundary = {
        name = openbaoAwsBrokerBoundaryName;
        description = "Permissions boundary capping openbao-aws-broker to AssumeRole on OpenBao operator roles and self key rotation.";
        policy = lib.tf.ref "data.aws_iam_policy_document.openbao_aws_broker_boundary.json";
      };

      waybook_location_boundary = {
        name = waybookLocationBoundaryName;
        description = "Permissions boundary capping waybook-location-proxy to pinned Amazon Location v2 actions.";
        policy = lib.tf.ref "data.aws_iam_policy_document.waybook_location_boundary.json";
      };

      waybook_circuit_breaker_boundary = {
        name = waybookCircuitBreakerBoundaryName;
        description = "Permissions boundary capping waybook-location-circuit-breaker to PutUserPolicy and its log group.";
        policy = lib.tf.ref "data.aws_iam_policy_document.waybook_circuit_breaker_boundary.json";
      };
    };

    # Access keys for openbao-aws-broker are intentionally NOT managed in
    # OpenTofu state: bootstrap once via `aws iam create-access-key`, seed
    # `aws/config/root`, then immediately run `bao write -f aws/config/rotate-root`
    # so only OpenBao's encrypted Raft storage holds the active key.
    aws_iam_user.openbao_aws_broker = {
      name = openbaoAwsBrokerUserName;
      permissions_boundary = lib.tf.ref "aws_iam_policy.openbao_aws_broker_boundary.arn";
    };

    aws_iam_user_policy.openbao_aws_broker = {
      name = "assume-openbao-roles";
      user = lib.tf.ref "aws_iam_user.openbao_aws_broker.name";
      policy = lib.tf.ref "data.aws_iam_policy_document.openbao_aws_broker_boundary.json";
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

      tailscale_plan = {
        name = tailscalePlanRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.tailscale_plan_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      tailscale_apply = {
        name = tailscaleApplyRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.tailscale_apply_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      openbao_operator_state = {
        name = openbaoOperatorStateRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.openbao_broker_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      openbao_operator_admin = {
        name = openbaoOperatorAdminRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.openbao_broker_trust.json";
        max_session_duration = tokenSessionSeconds;
      };
    }
    // lib.optionalAttrs (waybookRepoDid != null) {
      waybook_plan = {
        name = waybookPlanRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.waybook_plan_trust.json";
        max_session_duration = tokenSessionSeconds;
      };

      waybook_apply = {
        name = waybookApplyRoleName;
        assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.waybook_apply_trust.json";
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

      tailscale_plan = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.tailscale_plan.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.tailscale_plan_permissions.json";
      };

      tailscale_apply = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.tailscale_apply.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.tailscale_apply_permissions.json";
      };

      openbao_operator_state = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.openbao_operator_state.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.openbao_operator_state_permissions.json";
      };
    }
    // lib.optionalAttrs (waybookRepoDid != null) {
      waybook_plan = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.waybook_plan.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.waybook_plan_permissions.json";
      };

      waybook_apply = {
        name = inlinePolicyName;
        role = lib.tf.ref "aws_iam_role.waybook_apply.id";
        policy = lib.tf.ref "data.aws_iam_policy_document.waybook_apply_permissions.json";
      };
    };

    aws_iam_role_policy_attachment.openbao_operator_admin = {
      role = lib.tf.ref "aws_iam_role.openbao_operator_admin.name";
      policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess";
    };
  };

  # The operator copies these ARNs into the GitHub environment variables
  # AWS_TOFU_ROLE_ARN (cloudflare-plan/apply, aws-plan/apply, and
  # tailscale-plan/apply) and records the bucket name in the flake constants.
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

    tailscale_tofu_plan_role_arn = {
      value = lib.tf.ref "aws_iam_role.tailscale_plan.arn";
    };

    tailscale_tofu_apply_role_arn = {
      value = lib.tf.ref "aws_iam_role.tailscale_apply.arn";
    };

    tofu_state_bucket = {
      value = lib.tf.ref "aws_s3_bucket.state.bucket";
    };

    openbao_unseal_boundary_arn = {
      value = lib.tf.ref "aws_iam_policy.openbao_unseal_boundary.arn";
    };

    openbao_aws_broker_user_name = {
      value = lib.tf.ref "aws_iam_user.openbao_aws_broker.name";
    };

    openbao_aws_broker_boundary_arn = {
      value = lib.tf.ref "aws_iam_policy.openbao_aws_broker_boundary.arn";
    };

    openbao_operator_state_role_arn = {
      value = lib.tf.ref "aws_iam_role.openbao_operator_state.arn";
    };

    openbao_operator_admin_role_arn = {
      value = lib.tf.ref "aws_iam_role.openbao_operator_admin.arn";
    };

    waybook_location_boundary_arn = {
      value = lib.tf.ref "aws_iam_policy.waybook_location_boundary.arn";
    };

    waybook_circuit_breaker_boundary_arn = {
      value = lib.tf.ref "aws_iam_policy.waybook_circuit_breaker_boundary.arn";
    };

    spindle_oidc_provider_arn = {
      value = lib.tf.ref "aws_iam_openid_connect_provider.spindle.arn";
    };
  }
  // lib.optionalAttrs (waybookRepoDid != null) {
    waybook_tofu_plan_role_arn = {
      value = lib.tf.ref "aws_iam_role.waybook_plan.arn";
    };

    waybook_tofu_apply_role_arn = {
      value = lib.tf.ref "aws_iam_role.waybook_apply.arn";
    };
  };
}
