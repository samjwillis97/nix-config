{
  lib,
  stateSettings,
  ...
}:
let
  inherit (stateSettings) bucket cloudflareKey region;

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

  # Role and inline-policy names are stable so the operator and the workflows
  # can refer to them without reading state.
  planRoleName = "NixConfigTofuPlan";
  applyRoleName = "NixConfigTofuApply";
  inlinePolicyName = "state-access";
  tokenSessionSeconds = 3600;

  # S3 object and bucket ARNs the roles are scoped to.
  bucketArn = "arn:aws:s3:::${bucket}";
  bucketObjectsArn = "${bucketArn}/*";
  stateObjectArn = "${bucketArn}/${cloudflareKey}";
  lockObjectArn = "${stateObjectArn}.tflock";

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

    aws_iam_role.plan = {
      name = planRoleName;
      assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.plan_trust.json";
      max_session_duration = tokenSessionSeconds;
    };

    aws_iam_role.apply = {
      name = applyRoleName;
      assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.apply_trust.json";
      max_session_duration = tokenSessionSeconds;
    };

    aws_iam_role_policy.plan = {
      name = inlinePolicyName;
      role = lib.tf.ref "aws_iam_role.plan.id";
      policy = lib.tf.ref "data.aws_iam_policy_document.plan_permissions.json";
    };

    aws_iam_role_policy.apply = {
      name = inlinePolicyName;
      role = lib.tf.ref "aws_iam_role.apply.id";
      policy = lib.tf.ref "data.aws_iam_policy_document.apply_permissions.json";
    };
  };

  # The operator copies these ARNs into the GitHub environment variables
  # AWS_TOFU_ROLE_ARN and records the bucket name in the flake constants.
  output = {
    tofu_plan_role_arn = {
      value = lib.tf.ref "aws_iam_role.plan.arn";
    };

    tofu_apply_role_arn = {
      value = lib.tf.ref "aws_iam_role.apply.arn";
    };

    tofu_state_bucket = {
      value = lib.tf.ref "aws_s3_bucket.state.bucket";
    };
  };
}
