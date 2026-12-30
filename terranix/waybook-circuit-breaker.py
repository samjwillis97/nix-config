"""Emergency circuit breaker Lambda for Waybook's Amazon Location v2 proxy.

Triggered via SNS by a CloudWatch CallCount spike alarm or AWS Budgets alert.
Attaches an explicit Deny inline policy to the proxy IAM user so Amazon
Location stops billing immediately while Waybook falls back to OpenFreeMap.
"""

import json
import os
import boto3

iam = boto3.client("iam")

DENY_POLICY = json.dumps(
    {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "EmergencyLocationCircuitBreaker",
                "Effect": "Deny",
                "Action": ["geo-maps:*", "geo-places:*", "geo-routes:*", "geo:*"],
                "Resource": "*",
            }
        ],
    }
)


def handler(event, _context):
    user_name = os.environ["TARGET_IAM_USER"]
    policy_name = os.environ["DENY_POLICY_NAME"]
    iam.put_user_policy(
        UserName=user_name,
        PolicyName=policy_name,
        PolicyDocument=DENY_POLICY,
    )
    print(
        json.dumps(
            {
                "event": "circuit_breaker_tripped",
                "user": user_name,
                "policy": policy_name,
            }
        )
    )
    return {"status": "revoked", "user": user_name}
