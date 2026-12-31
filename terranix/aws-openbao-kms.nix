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
  openbaoUnsealBoundaryArn = "arn:aws:iam::${stateSettings.accountId}:policy/NixConfigOpenBaoUnsealBoundary";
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

      # Required by the ABAC tag conditions on NixConfigAwsTofuApply and
      # NixConfigOpenBaoUnsealBoundary (SEC-08).
      tags = {
        ManagedBy = "nix-config";
        Stack = "aws-openbao-kms";
      };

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
      # Deterministic Permissions Boundary managed by terranix/aws-state.nix (SEC-03).
      permissions_boundary = openbaoUnsealBoundaryArn;
    };

    aws_iam_user_policy.openbao_unseal = {
      name = iamPolicyName;
      user = lib.tf.ref "aws_iam_user.openbao_unseal.name";
      policy = lib.tf.ref "data.aws_iam_policy_document.openbao_unseal.json";
    };

    # Do NOT manage aws_iam_access_key.openbao_unseal in OpenTofu (SEC-04):
    # storing a KMS decrypt secret key in the shared S3 state bucket exposes it
    # to every reader of state (including aws-plan). Instead, the operator
    # creates the access key once out-of-band:
    #
    #   aws iam create-access-key --user-name openbao-teeny-unseal
    #
    # and stores it directly in SOPS (secrets/openbao/teeny.yaml) as an AWS
    # shared credentials file loaded via systemd LoadCredential and
    # AWS_SHARED_CREDENTIALS_FILE, so no KMS decrypt key ever enters S3 state.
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
  };
}
