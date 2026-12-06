# Homeostasis Simulator

Run `node web/server.js` from the repository root and open `http://127.0.0.1:8080`. Run `npm test` from `web`. Live runs execute in a browser worker. The public website also includes saved studies.

## AWS deployment

The [GitHub Actions workflow](.github/workflows/aws.yml) deploys the Node image to ECS Express Mode and the Python explanation image to Lambda in **ap-southeast-2**. Cognito handles sign-in. API Gateway validates access tokens, and Lambda requires the `Explainers` group before invoking Bedrock. DynamoDB enforces five requests per user per calendar minute. The public client configuration contains only the API URL, login domain and client ID.

### One-time account setup

Use an AWS profile with permission to create the state bucket, GitHub OIDC provider, deployment role, and its policy. Check your identity with `aws sts get-caller-identity`. The account needs a default VPC with public subnets in at least two Availability Zones in ap-southeast-2 and access to the Bedrock model `amazon.nova-lite-v1:0`. The state bucket name **terraform-homeo** must be available globally or already owned by this account.

1. From the repository root, run `terraform -chdir=infra/bootstrap init`, then `terraform -chdir=infra/bootstrap plan`. For a fresh account run `terraform -chdir=infra/bootstrap apply`. If your account already owns this dedicated bucket, first import it using `terraform -chdir=infra/bootstrap import aws_s3_bucket.state terraform-homeo` and review the proposed changes. If the account already has GitHub's OIDC provider, set `TF_VAR_existing_github_provider_arn` before planning. If bootstrapping previously completed, reconnect to its existing remote state as described below before planning.
2. In `infra/bootstrap/backend.generated.tf` place the following block. Run `terraform -chdir=infra/bootstrap init -migrate-state` and confirm the state copy. Verify with `terraform -chdir=infra/bootstrap state list`. On a fresh checkout of an already bootstrapped account, create this file first and use ordinary `terraform init` in that directory. Keep local state backups private.

```hcl
terraform {
  backend "s3" {
    bucket       = "terraform-homeo"
    key          = "bootstrap/terraform.tfstate"
    region       = "ap-southeast-2"
    encrypt      = true
    use_lockfile = true
  }
}
```

3. In the GitHub repository create environment **production**, restrict it to branch **main**, and configure two environment variables. Set `AWS_DEPLOY_ROLE_ARN` to the output of `terraform -chdir=infra/bootstrap output -raw deployment_role`, and `BUDGET_ALERT_EMAIL` to your billing alert recipient. The bootstrap trust policy is for `stalinbabu28/homeostasis-simulator`. Review the generated deployment permissions before applying in a shared AWS account. The bootstrap accepts a custom deployment policy ARN.

### Operate from GitHub Actions

Tests run when you select **Run test job before infrastructure** on a manual run. Pushes skip the test job. To manage AWS, select **Actions → Homeostasis Simulator → Run workflow**, select **feature/aws**, and choose an operation.

| Operation | Result |
| --- | --- |
| `plan` | Shows proposed changes to ECR and the application using the selected commit. |
| `apply` | Creates ECR repositories, builds missing Linux/amd64 images with immutable commit tags, deploys the application, checks its public URL and anonymous API protection, and prints the URL in the job summary. Rerun after a partial failure. |
| `destroy` | Deletes the application, Cognito accounts, rate-limit data, logs, budget and both ECR repositories with their images. Keeps the bootstrap role and S3 state for recreation. |

For deployment, choose `apply` (the manual default). Review both Terraform plans in the **plan** job, then select **Review deployments** and approve **production-approval**. The apply job uses those saved plans. Destroy follows the same approval process with deletion plans. Pushes and manual `plan` runs stop after planning.

In repository **Settings ? Environments**, configure **production-approval** with a required reviewer and allow deployments from **feature/aws**. Keep AWS credentials in the existing **production** environment. The approval job checks GitHub's review history before permitting apply. Start a fresh workflow run if a saved plan expires or Terraform reports stale state.

The two application states use S3 native locks under `homeosim/registry.tfstate` and `homeosim/app.tfstate`. The bucket has public access blocked, encryption and version history. If an older SAM stack was deployed separately, it has a separate lifecycle.

ECS tasks, the managed load balancer, public IPv4 addresses, storage and requests can incur charges while deployed. The account-wide budget sends an alert at 80% of USD 20 per month. Destroy the application when the demo is over.

### Enable explanations

Invite a user in the deployed Cognito user pool and add the user to **Explainers**. The Terraform application output `user_pool_id` identifies the pool. Open the public simulator, select a live or saved run and click **Explain this run**. Check the returned numbers against that run. Use a new sign-in after changing group membership.

### Local container build

```sh
docker build -t homeosim-web .
docker run --rm -p 127.0.0.1:8080:8080 homeosim-web
docker build --platform linux/amd64 --provenance=false -t homeosim-explainer aws/function
```
