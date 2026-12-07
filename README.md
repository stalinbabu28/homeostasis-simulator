# Homeostasis Simulator

An educational multi-agent simulator for studying how organ controllers share limited blood flow during exercise, heat and dehydration. Start with **Simulate**, then use **Compare** to replay the same situation under two controllers.

| If you want to… | Read |
| --- | --- |
| Understand the application, Docker images, AWS architecture, security scans or deployment pipeline | [How the Homeostasis Simulator works](docs/SYSTEM_GUIDE.md) |
| Trace an equation, unit, parameter or safety property | [v3 model contract](docs/V3_MODEL_CONTRACT.md) |
| Follow model validation and research milestones | [v3 progress record](docs/V3_PROGRESS.md) |
| Read the research report | [Project report](docs/report/GroupNameReport.pdf) |

Run `node web/server.js` from the repository root and open `http://127.0.0.1:8080`. Run `npm test` from `web`. Live runs execute in a browser worker. The public website also includes saved studies.

## AWS deployment

The [GitHub Actions workflow](.github/workflows/aws.yml) deploys the Node image to ECS Express Mode and the Python explanation image to Lambda in **ap-southeast-2**. Cognito handles sign-in. API Gateway validates access tokens, and Lambda requires the `Explainers` group before invoking Bedrock. DynamoDB enforces five requests per user per calendar minute. The public client configuration contains only the API URL, login domain and client ID.

### Existing AWS account resources

The pipeline uses the manually managed S3 bucket `terraform-homeo` in `ap-southeast-2` for Terraform state and lock files. The deployment identity needs bucket-list access, state read/write access and permission to create and delete lock objects.

Configure the existing deployment IAM user's credentials as GitHub secrets `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` available to the **production** environment. The workflow uses that user to assume the existing `GitHubActionsDeployRole`. The user needs `sts:AssumeRole` permission, and the role must trust the user and have the permissions needed for state and application deployment. Allow deployment from `feature/aws`. The workflow supplies the budget alert recipient by default. To change it, set the production environment variable `BUDGET_ALERT_EMAIL`.

The application uses the default VPC with public subnets in at least two Sydney Availability Zones and the Bedrock model `amazon.nova-lite-v1:0`.

### Operate from GitHub Actions

Tests, security analysis, deployment, and the post-deployment BrowserStack, k6 and ZAP checks have independent checkboxes and default to off. For a checks-only run, select the tests or scans you want. To manage AWS, select **feature/aws**, check **Run the selected AWS infrastructure operation**, and choose an operation below.

| Operation | Result |
| --- | --- |
| `plan` | Shows proposed changes to ECR and the application using the selected commit. |
| `apply` | Creates ECR repositories, builds missing Linux/amd64 images with immutable commit tags, deploys the application, checks its public URL and anonymous API protection, and prints the URL in the job summary. Rerun after a partial failure. |
| `destroy` | Deletes the application, Cognito accounts, rate-limit data, logs, budget and both ECR repositories with their images. The manually managed state bucket and deployment identity survive teardown. |

For deployment, choose `apply` (the manual default). Review both Terraform plans in the **plan** job, then select **Review deployments** and approve **production-approval**. The apply job uses those saved plans. Destroy follows the same approval process with deletion plans. Manual `plan` runs stop after planning.

In repository **Settings → Environments**, configure **production-approval** with a required reviewer and allow deployments from **feature/aws**. GitHub enforces approval through this environment's protection settings. Keep AWS credentials in the existing **production** environment. Start a fresh workflow run if a saved plan expires or Terraform reports stale state.

The two application states use S3 native locks under `homeosim/registry.tfstate` and `homeosim/app.tfstate`. Configure bucket versioning, encryption and public-access blocking on the manually managed bucket. If an older SAM stack was deployed separately, it has a separate lifecycle.

ECS tasks, the managed load balancer, public IPv4 addresses, storage and requests can incur charges while deployed. The account-wide budget sends an alert at 80% of USD 20 per month. Destroy the application when the demo is over.

### Enable explanations

Invite a user in the deployed Cognito user pool and add the user to **Explainers**. The Terraform application output `user_pool_id` identifies the pool. Open the public simulator, select a live or saved run and click **Explain this run**. Check the returned numbers against that run. Use a new sign-in after changing group membership.

### Local container build

```sh
docker build -t homeosim-web .
docker run --rm -p 127.0.0.1:8080:8080 homeosim-web
docker build --platform linux/amd64 --provenance=false -t homeosim-explainer aws/function
```
