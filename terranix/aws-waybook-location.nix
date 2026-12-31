{
  lib,
  circuitBreakerZip,
  locationSettings,
  stateSettings,
  ...
}:
let
  inherit (locationSettings)
    region
    monthlyBudgetUsd
    spikeCallThreshold
    spikePeriodSeconds
    alertEmail
    ;

  iamUserName = "waybook-location-proxy";
  iamPolicyName = "waybook-location-v2-least-privilege";
  emergencyDenyPolicyName = "waybook-location-circuit-breaker-deny";
  circuitBreakerName = "waybook-location-circuit-breaker";

  # Deterministic IAM Permissions Boundary ARNs managed by terranix/aws-state.nix.
  waybookLocationBoundaryArn = "arn:aws:iam::${stateSettings.accountId}:policy/NixConfigWaybookLocationBoundary";
  waybookCircuitBreakerBoundaryArn = "arn:aws:iam::${stateSettings.accountId}:policy/NixConfigWaybookCircuitBreakerBoundary";

  geoMapsProviderArn = "arn:aws:geo-maps:${region}::provider/default";
  geoPlacesProviderArn = "arn:aws:geo-places:${region}::provider/default";
in
{
  terraform.required_providers.aws = {
    source = "hashicorp/aws";
    version = "~> 5.100";
  };

  terraform.backend.s3 = {
    inherit (stateSettings) bucket region;
    key = stateSettings.waybookLocationKey;
    encrypt = true;
    use_lockfile = true;
  };

  provider.aws.region = region;

  data.aws_iam_policy_document = {
    # Strict least-privilege policy: only stateless Amazon Location v2 map tiles
    # and SearchText/GetPlace operations in the pinned region.
    waybook_location = {
      statement = [
        {
          sid = "WaybookGeoMapsReadOnly";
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
          sid = "WaybookGeoPlacesSearchAndSave";
          effect = "Allow";
          actions = [
            "geo-places:SearchText"
            "geo-places:GetPlace"
          ];
          resources = [ geoPlacesProviderArn ];
        }
      ];
    };

    circuit_breaker_trust = {
      statement = [
        {
          sid = "LambdaAssumeRole";
          effect = "Allow";
          actions = [ "sts:AssumeRole" ];
          principals = [
            {
              type = "Service";
              identifiers = [ "lambda.amazonaws.com" ];
            }
          ];
        }
      ];
    };

    circuit_breaker_permissions = {
      statement = [
        {
          sid = "AttachEmergencyDenyPolicy";
          effect = "Allow";
          actions = [ "iam:PutUserPolicy" ];
          resources = [ (lib.tf.ref "aws_iam_user.waybook_location.arn") ];
        }
        {
          sid = "WriteLambdaLogs";
          effect = "Allow";
          actions = [
            "logs:CreateLogGroup"
            "logs:CreateLogStream"
            "logs:PutLogEvents"
          ];
          resources = [
            "arn:aws:logs:${region}:${stateSettings.accountId}:log-group:/aws/lambda/${circuitBreakerName}:*"
          ];
        }
      ];
    };
  };

  resource = {
    aws_iam_user.waybook_location = {
      name = iamUserName;
      permissions_boundary = waybookLocationBoundaryArn;
    };

    aws_iam_user_policy.waybook_location = {
      name = iamPolicyName;
      user = lib.tf.ref "aws_iam_user.waybook_location.name";
      policy = lib.tf.ref "data.aws_iam_policy_document.waybook_location.json";
    };

    # Kept in state to avoid disrupting the live Waybook proxy. As an optional
    # future hardening step (SEC-04), rotate this key out-of-band via
    # `aws iam create-access-key` and remove this resource (or add a required
    # reviewer to the `aws-plan` environment). See terranix/README.md.
    aws_iam_access_key.waybook_location = {
      user = lib.tf.ref "aws_iam_user.waybook_location.name";
    };

    aws_sns_topic.circuit_breaker = {
      name = circuitBreakerName;
    };

    aws_iam_role.circuit_breaker = {
      name = circuitBreakerName;
      assume_role_policy = lib.tf.ref "data.aws_iam_policy_document.circuit_breaker_trust.json";
      permissions_boundary = waybookCircuitBreakerBoundaryArn;
    };

    aws_iam_role_policy.circuit_breaker = {
      name = "${circuitBreakerName}-policy";
      role = lib.tf.ref "aws_iam_role.circuit_breaker.id";
      policy = lib.tf.ref "data.aws_iam_policy_document.circuit_breaker_permissions.json";
    };

    aws_lambda_function.circuit_breaker = {
      function_name = circuitBreakerName;
      role = lib.tf.ref "aws_iam_role.circuit_breaker.arn";
      handler = "index.handler";
      runtime = "python3.12";
      timeout = 10;
      memory_size = 128;
      filename = "${circuitBreakerZip}";
      source_code_hash = lib.tf.ref ''filebase64sha256("${circuitBreakerZip}")'';

      environment.variables = {
        TARGET_IAM_USER = lib.tf.ref "aws_iam_user.waybook_location.name";
        DENY_POLICY_NAME = emergencyDenyPolicyName;
      };
    };

    aws_lambda_permission.circuit_breaker_sns = {
      statement_id = "AllowExecutionFromSNS";
      action = "lambda:InvokeFunction";
      function_name = lib.tf.ref "aws_lambda_function.circuit_breaker.function_name";
      principal = "sns.amazonaws.com";
      source_arn = lib.tf.ref "aws_sns_topic.circuit_breaker.arn";
    };

    aws_sns_topic_subscription.circuit_breaker_lambda = {
      topic_arn = lib.tf.ref "aws_sns_topic.circuit_breaker.arn";
      protocol = "lambda";
      endpoint = lib.tf.ref "aws_lambda_function.circuit_breaker.arn";
    };

    # CloudWatch safety net: trips the Lambda circuit breaker if Amazon Location
    # calls surge past spikeCallThreshold within spikePeriodSeconds.
    aws_cloudwatch_metric_alarm.location_spike = {
      alarm_name = "${circuitBreakerName}-call-spike";
      alarm_description = "Auto-revokes waybook-location-proxy IAM permissions if Amazon Location traffic spikes abnormally.";
      namespace = "AWS/Location";
      metric_name = "CallCount";
      statistic = "Sum";
      period = spikePeriodSeconds;
      evaluation_periods = 1;
      threshold = spikeCallThreshold;
      comparison_operator = "GreaterThanOrEqualToThreshold";
      treat_missing_data = "notBreaching";
      alarm_actions = [ (lib.tf.ref "aws_sns_topic.circuit_breaker.arn") ];
    };

    # Monthly AWS Budget guarding total Amazon Location Service spend.
    aws_budgets_budget.waybook_location = {
      name = "waybook-amazon-location-monthly";
      budget_type = "COST";
      limit_amount = toString monthlyBudgetUsd;
      limit_unit = "USD";
      time_unit = "MONTHLY";

      cost_filter = [
        {
          name = "Service";
          values = [ "Amazon Location Service" ];
        }
      ];

      notification =
        let
          baseTargets = {
            subscriber_sns_topic_arns = [ (lib.tf.ref "aws_sns_topic.circuit_breaker.arn") ];
          }
          // lib.optionalAttrs (alertEmail != null) {
            subscriber_email_addresses = [ alertEmail ];
          };
        in
        [
          (
            baseTargets
            // {
              comparison_operator = "GREATER_THAN";
              threshold = 50;
              threshold_type = "PERCENTAGE";
              notification_type = "ACTUAL";
            }
          )
          (
            baseTargets
            // {
              comparison_operator = "GREATER_THAN";
              threshold = 100;
              threshold_type = "PERCENTAGE";
              notification_type = "ACTUAL";
            }
          )
          (
            baseTargets
            // {
              comparison_operator = "GREATER_THAN";
              threshold = 100;
              threshold_type = "PERCENTAGE";
              notification_type = "FORECASTED";
            }
          )
        ];
    };
  };

  output = {
    waybook_location_region = {
      value = region;
    };

    waybook_location_iam_user = {
      value = lib.tf.ref "aws_iam_user.waybook_location.name";
    };

    waybook_location_circuit_breaker_topic_arn = {
      value = lib.tf.ref "aws_sns_topic.circuit_breaker.arn";
    };

    waybook_aws_access_key_id = {
      sensitive = true;
      value = lib.tf.ref "aws_iam_access_key.waybook_location.id";
    };

    waybook_aws_secret_access_key = {
      sensitive = true;
      value = lib.tf.ref "aws_iam_access_key.waybook_location.secret";
    };
  };
}
