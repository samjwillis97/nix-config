{
  lib,
  stateSettings,
  ...
}:
let
  inherit (stateSettings) region;

  # Stable resource names so operators and runbooks can reference the key alias
  # and IAM user without inspecting state.
  kmsAliasName = "alias/openbao-teeny-unseal";
  iamUserName = "openbao-teeny-unseal";
  iamPolicyName = "openbao-teeny-unseal-kms";
  deletionWindowDays = 30;
in
{
  terraform.required_providers.aws = {
    source = "hashicorp/aws";
    version = "~> 5.100";
  };

  # State lives in the shared S3 bucket created by aws-state (SSE-AES256,
  # private, versioned, native .tflock locking). Plan and apply run via GitHub
  # Actions using the aws-plan and aws-apply environments after aws-state
  # provisions the NixConfigAwsTofuPlan and NixConfigAwsTofuApply OIDC roles.
  terraform.backend.s3 = {
    inherit (stateSettings) bucket region;
    key = stateSettings.openbaoKmsKey;
    encrypt = true;
    use_lockfile = true;
  };

  # Pin the region so ambient credentials cannot create the unseal key in a
  # different region by mistake.
  provider.aws.region = region;

  data.aws_iam_policy_document = {
    # Strict least-privilege policy: OpenBao's awskms seal only needs Encrypt,
    # Decrypt, and DescribeKey on this single symmetric CMK. No wildcards.
    openbao_unseal = {
      statement = [
        {
          sid = "OpenBaoKmsAutoUnseal";
          effect = "Allow";
          actions = [
            "kms:Encrypt"
            "kms:Decrypt"
            "kms:DescribeKey"
          ];
          resources = [ (lib.tf.ref "aws_kms_key.openbao_unseal.arn") ];
        }
      ];
    };
  };

  resource = {
    # Leaving `policy` unset applies AWS's default key policy (account root
    # delegates access to IAM policies), which avoids locking operators out of
    # a key protected by prevent_destroy.
    aws_kms_key.openbao_unseal = {
      description = "OpenBao auto-unseal root key for teeny";
      key_usage = "ENCRYPT_DECRYPT";
      customer_master_key_spec = "SYMMETRIC_DEFAULT";
      enable_key_rotation = true;
      deletion_window_in_days = deletionWindowDays;

      # Deleting or destroying this CMK permanently renders OpenBao's Raft
      # storage unrecoverable (even with recovery keys, which cannot replace
      # the seal wrapper key without a seal migration).
      lifecycle.prevent_destroy = true;
    };

    aws_kms_alias.openbao_unseal = {
      name = kmsAliasName;
      target_key_id = lib.tf.ref "aws_kms_key.openbao_unseal.key_id";
    };

    aws_iam_user.openbao_unseal = {
      name = iamUserName;
    };

    aws_iam_user_policy.openbao_unseal = {
      name = iamPolicyName;
      user = lib.tf.ref "aws_iam_user.openbao_unseal.name";
      policy = lib.tf.ref "data.aws_iam_policy_document.openbao_unseal.json";
    };

    # Mirrors terranix/aws-waybook-location.nix: OpenTofu creates the IAM
    # access key and exposes it via sensitive outputs so the operator can copy
    # it directly into teeny's bootstrap SOPS secret (AWS_ACCESS_KEY_ID /
    # AWS_SECRET_ACCESS_KEY). Note that the secret is stored in the shared S3
    # state bucket (SSE-AES256, private, versioned); treat the state object as
    # secret material. To rotate out-of-band without keeping secrets in state,
    # remove this resource after creating a replacement key via the AWS
    # CLI/console.
    aws_iam_access_key.openbao_unseal = {
      user = lib.tf.ref "aws_iam_user.openbao_unseal.name";
    };
  };

  output = {
    kms_key_id = {
      value = lib.tf.ref "aws_kms_key.openbao_unseal.key_id";
    };

    kms_key_arn = {
      value = lib.tf.ref "aws_kms_key.openbao_unseal.arn";
    };

    kms_key_alias = {
      value = lib.tf.ref "aws_kms_alias.openbao_unseal.name";
    };

    iam_user_name = {
      value = lib.tf.ref "aws_iam_user.openbao_unseal.name";
    };

    region = {
      value = region;
    };

    openbao_aws_access_key_id = {
      sensitive = true;
      value = lib.tf.ref "aws_iam_access_key.openbao_unseal.id";
    };

    openbao_aws_secret_access_key = {
      sensitive = true;
      value = lib.tf.ref "aws_iam_access_key.openbao_unseal.secret";
    };
  };
}
