variable "deployment_policy_arn" {
  description = "Account-managed policy granting application provisioning and state access"
  type        = string
  default     = null
}
variable "existing_github_provider_arn" {
  description = "Existing GitHub OIDC provider in accounts that already have one"
  type        = string
  default     = ""
}
resource "aws_iam_openid_connect_provider" "github" {
  count          = var.existing_github_provider_arn == "" ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}
resource "aws_iam_role" "github" {
  name = "homeosim-github-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = var.existing_github_provider_arn != "" ? var.existing_github_provider_arn : aws_iam_openid_connect_provider.github[0].arn }
      Condition = { StringEquals = {
        "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
        "token.actions.githubusercontent.com:sub" = "repo:stalinbabu28/homeostasis-simulator:environment:production"
      } }
    }]
  })
}
resource "aws_iam_role_policy_attachment" "deploy" {
  role       = aws_iam_role.github.name
  policy_arn = coalesce(var.deployment_policy_arn, one(aws_iam_policy.deployment[*].arn))
}
output "deployment_role" { value = aws_iam_role.github.arn }
