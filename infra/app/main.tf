terraform {
  required_version = ">= 1.10, < 2.0"
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}
provider "aws" {
  region = "ap-southeast-2"
}
variable "image_tag" { type = string }
variable "alert_email" {
  type     = string
  nullable = false
  validation {
    condition     = can(regex("^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$", trimspace(var.alert_email)))
    error_message = "Set BUDGET_ALERT_EMAIL in the GitHub production environment to the billing alert recipient's email address."
  }
}
data "aws_caller_identity" "current" {}
locals {
  name     = "homeosim"
  registry = "${data.aws_caller_identity.current.account_id}.dkr.ecr.ap-southeast-2.amazonaws.com/homeosim"
  roles    = { execution = "ecs-tasks.amazonaws.com", infrastructure = "ecs.amazonaws.com", explainer = "lambda.amazonaws.com" }
  policies = {
    execution      = "service-role/AmazonECSTaskExecutionRolePolicy"
    infrastructure = "service-role/AmazonECSInfrastructureRoleforExpressGatewayServices"
    explainer      = "service-role/AWSLambdaBasicExecutionRole"
  }
  site = "https://${trimsuffix(trimprefix(one(aws_ecs_express_gateway_service.web.ingress_paths[*].endpoint), "https://"), "/")}"
}
resource "aws_iam_role" "runtime" {
  for_each           = local.roles
  name_prefix        = "homeosim-${each.key}-"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = each.value } }] })
}
resource "aws_iam_role_policy_attachment" "runtime" {
  for_each   = local.policies
  role       = aws_iam_role.runtime[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/${each.value}"
}
resource "aws_ecs_cluster" "app" { name = local.name }
resource "aws_cloudwatch_log_group" "web" {
  name              = "/ecs/homeosim"
  retention_in_days = 14
}
resource "aws_ecs_express_gateway_service" "web" {
  service_name            = local.name
  cluster                 = aws_ecs_cluster.app.arn
  execution_role_arn      = aws_iam_role.runtime["execution"].arn
  infrastructure_role_arn = aws_iam_role.runtime["infrastructure"].arn
  wait_for_steady_state   = true
  cpu                     = "256"
  memory                  = "512"
  health_check_path       = "/"
  primary_container {
    image          = "${local.registry}/web:${var.image_tag}"
    container_port = 8080
    environment {
      name  = "CONFIG_ENDPOINT"
      value = "${aws_apigatewayv2_api.app.api_endpoint}/config"
    }
    aws_logs_configuration {
      log_group         = aws_cloudwatch_log_group.web.name
      log_stream_prefix = "web"
    }
  }
  scaling_target {
    min_task_count            = 1
    max_task_count            = 2
    auto_scaling_metric       = "AVERAGE_CPU"
    auto_scaling_target_value = 60
  }
  depends_on = [aws_iam_role_policy_attachment.runtime]
}
resource "aws_cognito_user_pool" "app" {
  name                     = local.name
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  admin_create_user_config { allow_admin_create_user_only = true }
}
resource "aws_cognito_user_group" "approved" {
  name         = "Explainers"
  user_pool_id = aws_cognito_user_pool.app.id
}
resource "aws_cognito_user_pool_domain" "login" {
  domain       = "homeosim-${data.aws_caller_identity.current.account_id}"
  user_pool_id = aws_cognito_user_pool.app.id
}
resource "aws_cognito_user_pool_client" "app" {
  name                                 = local.name
  user_pool_id                         = aws_cognito_user_pool.app.id
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = ["${local.site}/signin.html"]
}
resource "aws_dynamodb_table" "limits" {
  name         = "homeosim-rate-limits"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"
  attribute {
    name = "id"
    type = "S"
  }
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}
resource "aws_iam_role_policy" "inference" {
  role = aws_iam_role.runtime["explainer"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "bedrock:InvokeModel", Resource = "arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-lite-v1:0" },
    { Effect = "Allow", Action = "dynamodb:UpdateItem", Resource = aws_dynamodb_table.limits.arn }
  ] })
}
resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/homeosim-explainer"
  retention_in_days = 14
}
resource "aws_lambda_function" "explain" {
  function_name = "homeosim-explainer"
  role          = aws_iam_role.runtime["explainer"].arn
  package_type  = "Image"
  image_uri     = "${local.registry}/explainer:${var.image_tag}"
  timeout       = 25
  memory_size   = 256
  environment {
    variables = {
      LIMIT_TABLE = aws_dynamodb_table.limits.name
      MODEL_ID    = "amazon.nova-lite-v1:0"
      CLIENT      = aws_cognito_user_pool_client.app.id
      AUTH        = "https://${aws_cognito_user_pool_domain.login.domain}.auth.ap-southeast-2.amazoncognito.com"
      API         = "${aws_apigatewayv2_api.app.api_endpoint}/api/explain"
    }
  }
  depends_on = [aws_cloudwatch_log_group.lambda, aws_iam_role_policy.inference]
}
resource "aws_apigatewayv2_api" "app" {
  name          = local.name
  protocol_type = "HTTP"
  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["GET", "POST"]
    allow_headers = ["authorization", "content-type"]
  }
}
resource "aws_apigatewayv2_authorizer" "users" {
  api_id           = aws_apigatewayv2_api.app.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    audience = [aws_cognito_user_pool_client.app.id]
    issuer   = "https://${aws_cognito_user_pool.app.endpoint}"
  }
}
resource "aws_apigatewayv2_integration" "lambda" {
  api_id                 = aws_apigatewayv2_api.app.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.explain.invoke_arn
  payload_format_version = "2.0"
}
resource "aws_apigatewayv2_route" "config" {
  api_id    = aws_apigatewayv2_api.app.id
  route_key = "GET /config"
  target    = "integrations/${aws_apigatewayv2_integration.lambda.id}"
}
resource "aws_apigatewayv2_route" "explain" {
  api_id               = aws_apigatewayv2_api.app.id
  route_key            = "POST /api/explain"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.users.id
  authorization_scopes = ["openid"]
  target               = "integrations/${aws_apigatewayv2_integration.lambda.id}"
}
resource "aws_apigatewayv2_stage" "live" {
  api_id      = aws_apigatewayv2_api.app.id
  name        = "$default"
  auto_deploy = true
}
resource "aws_lambda_permission" "api" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.explain.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.app.execution_arn}/*/*/*"
}
resource "aws_budgets_budget" "monthly" {
  name         = "homeosim-account-monthly"
  budget_type  = "COST"
  limit_amount = "20"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [trimspace(var.alert_email)]
  }
}
output "site_url" { value = local.site }
output "user_pool_id" { value = aws_cognito_user_pool.app.id }
