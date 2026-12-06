locals {
  account       = data.aws_caller_identity.current.account_id
  runtime_roles = [for kind in ["execution", "infrastructure", "explainer"] : "arn:aws:iam::${local.account}:role/homeosim-${kind}-*"]
}
resource "aws_iam_policy" "deployment" {
  count = var.deployment_policy_arn == null ? 1 : 0
  name  = "homeosim-deployment"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:ListBucket", "s3:GetBucketLocation"], Resource = aws_s3_bucket.state.arn },
      { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject"], Resource = ["${aws_s3_bucket.state.arn}/homeosim/app.tfstate*", "${aws_s3_bucket.state.arn}/homeosim/registry.tfstate*"] },
      { Effect = "Allow", Action = "s3:DeleteObject", Resource = ["${aws_s3_bucket.state.arn}/homeosim/app.tfstate.tflock", "${aws_s3_bucket.state.arn}/homeosim/registry.tfstate.tflock"] },
      { Effect = "Allow", Action = "ecr:*", Resource = "arn:aws:ecr:ap-southeast-2:${local.account}:repository/homeosim/*" },
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken", "ec2:Describe*", "elasticloadbalancing:Describe*", "application-autoscaling:Describe*"], Resource = "*" },
      { Effect = "Allow", Action = ["ecs:*", "apigateway:*", "cognito-idp:*", "budgets:*"], Resource = "*" },
      { Effect = "Allow", Action = "lambda:*", Resource = "arn:aws:lambda:ap-southeast-2:${local.account}:function:homeosim-explainer" },
      { Effect = "Allow", Action = "dynamodb:*", Resource = "arn:aws:dynamodb:ap-southeast-2:${local.account}:table/homeosim-rate-limits" },
      { Effect = "Allow", Action = "logs:DescribeLogGroups", Resource = "*" },
      { Effect = "Allow", Action = "logs:*", Resource = ["arn:aws:logs:ap-southeast-2:${local.account}:log-group:/ecs/homeosim*", "arn:aws:logs:ap-southeast-2:${local.account}:log-group:/aws/lambda/homeosim-explainer*"] },
      { Effect = "Allow", Action = ["iam:CreateRole", "iam:DeleteRole", "iam:GetRole", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies", "iam:ListInstanceProfilesForRole", "iam:ListRoleTags", "iam:GetRolePolicy", "iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:UpdateAssumeRolePolicy", "iam:TagRole", "iam:UntagRole"], Resource = local.runtime_roles },
      { Effect = "Allow", Action = ["iam:AttachRolePolicy", "iam:DetachRolePolicy"], Resource = local.runtime_roles, Condition = { ArnEquals = { "iam:PolicyARN" = [for p in ["AmazonECSTaskExecutionRolePolicy", "AmazonECSInfrastructureRoleforExpressGatewayServices", "AWSLambdaBasicExecutionRole"] : "arn:aws:iam::aws:policy/service-role/${p}"] } } },
      { Effect = "Allow", Action = "iam:PassRole", Resource = local.runtime_roles, Condition = { StringEquals = { "iam:PassedToService" = ["ecs.amazonaws.com", "ecs-tasks.amazonaws.com", "lambda.amazonaws.com"] } } },
      { Effect = "Allow", Action = "iam:CreateServiceLinkedRole", Resource = "*", Condition = { StringEquals = { "iam:AWSServiceName" = ["ecs.amazonaws.com", "ecs.application-autoscaling.amazonaws.com", "elasticloadbalancing.amazonaws.com", "cognito-idp.amazonaws.com"] } } }
    ]
  })
}
