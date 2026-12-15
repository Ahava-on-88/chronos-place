# Setting up AWS for Chronos Place (dev)

This guide takes one AWS account from nothing to a running dev environment in Cape Town (af-south-1). Steps marked **you** need the account owner in person, because they involve a card, a password, a sign-in or AWS's terms. Everything else is commands you (or Claude, with your go-ahead) can run.

Nothing in this guide puts health data anywhere. Use synthetic data only (CLAUDE.md rule 6).

## What it costs

Dev sits mostly idle, but several services charge by the hour even when idle. These are AWS's published on-demand prices for af-south-1 (Price List API, read 2026-12-15), for a 730-hour month:

| Part | Price | About per month |
| --- | --- | --- |
| EKS cluster | $0.10 per hour | $73 |
| 2 worker nodes (t3.medium) | $0.0542 per hour each | $79 |
| NAT gateway (one, dev) | $0.057 per hour, plus $0.057 per GB | $42 + data |
| Aurora core + vault (0.5 ACU minimum each) | $0.16 per ACU-hour | $117 + storage |
| ElastiCache Serverless for Redis (1 GB minimum) | $0.167 per GB-hour | $122 |
| MSK (Kafka), 2 × kafka.t3.small with 10 GB each | $0.0593 per broker-hour, plus $0.1309 per GB-month | $87 + $3 |
| Backup storage beyond the free amount | $0.025 per GB-month | a few dollars for dev |

**Total: about $525 a month before data transfer, logs and keys.** Dev uses a small provisioned Kafka cluster because MSK Serverless would cost $724 a month on its own; staging and production can switch with `cluster_type = "serverless"` when traffic grows. One cheaper choice for dev is still open:

- **Cache:** ElastiCache Serverless for Valkey (Redis-compatible) bills from a smaller minimum at $0.112 per GB-hour.

Set a budget alert in step 3 so a surprise bill can't build up.

## 1. Open the AWS account (**you**)

1. Sign up at https://aws.amazon.com with an email address only used for this account. AWS asks for a card and phone verification, and you accept AWS's customer agreement.
2. Turn on multi-factor sign-in (MFA) for the root user: account menu → **Security credentials** → **Assign MFA device**. Use an authenticator app or a security key.
3. Don't create access keys for the root user.

## 2. Turn on the Cape Town region (**you**)

af-south-1 is an opt-in region. Account menu → **Account** → **AWS Regions** → **Africa (Cape Town)** → **Enable**. It can take a few minutes. Terraform fails with "invalid security token" in af-south-1 until this finishes.

## 3. Add a budget alert (**you**)

**Billing and Cost Management** → **Budgets** → **Create budget** → **Monthly cost budget**. Pick an amount (for example $600 to start) and your email. AWS emails you at 85% and 100%.

## 4. Make an everyday admin sign-in (**you**)

Root is for emergencies only. Use IAM Identity Center for daily work:

1. Open **IAM Identity Center** in af-south-1 → **Enable**.
2. **Users** → **Add user** for yourself. Set it up with MFA when the invite email arrives.
3. **Permission sets** → **Create** → predefined **AdministratorAccess**.
4. **AWS accounts** → your account → **Assign users** → yourself → **AdministratorAccess**.
5. Note the **AWS access portal URL** on the Identity Center dashboard.

## 5. Install the tools on your computer

- AWS CLI v2: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html
- Terraform 1.9 or later: https://developer.hashicorp.com/terraform/install
- kubectl: https://kubernetes.io/docs/tasks/tools/

Then sign in from a terminal (this opens a browser page where **you** sign in):

```sh
aws configure sso --profile chronos-dev
# SSO start URL: your AWS access portal URL from step 4
# SSO region: af-south-1
# Default region: af-south-1
aws sso login --profile chronos-dev
export AWS_PROFILE=chronos-dev
aws sts get-caller-identity   # shows your account ID and role
```

Keep the account ID and the role ARN it prints. You need both below.

## 6. Create the Terraform state store and the CI role

From the repository root:

```sh
cd infra/terraform/bootstrap
terraform init
terraform apply
```

This makes the encrypted S3 bucket and lock table that hold Terraform's state, plus the GitHub Actions sign-in and the `chronos-ci-github-actions` role, which can only push images to the `chronos/*` ECR repositories from the main branch. It costs cents a month. Keep the outputs:

```sh
terraform output
```

## 7. Fill in the dev settings

```sh
cd ../envs/dev
cp backend.hcl.example backend.hcl
cp terraform.tfvars.example terraform.tfvars
```

Both copies are git-ignored. Never commit them.

**backend.hcl**: put in `state_bucket_name`, `lock_table_name` and `state_kms_key_arn` from step 6.

**terraform.tfvars**:

- `core_account_id`: your 12-digit account ID.
- `key_admin_arns`: the IAM ARN of your admin role from step 4. It starts `arn:aws:iam::<account-id>:role/aws-reserved/sso.amazonaws.com/` and ends `AWSReservedSSO_AdministratorAccess_<suffix>`. This prints it:
  `aws iam list-roles --query "Roles[?contains(RoleName,'AdministratorAccess')].Arn"`
- `allowed_cidr_blocks`: your public IP followed by `/32` (https://checkip.amazonaws.com shows it). This is who can reach the Kubernetes API.
- `ci_role_arns`: `ci_role_arn` from step 6.
- `disclosure_service_role_arns`: leave empty for now.

## 8. Plan, check the cost, then apply

```sh
terraform init -backend-config=backend.hcl
terraform plan -out=dev.plan
```

Read the plan's summary line. On a first run it only adds resources (nothing to change or destroy). Hourly billing starts when you apply:

```sh
terraform apply dev.plan
```

The first apply takes about 30 to 40 minutes, mostly for EKS and Aurora.

Then connect kubectl:

```sh
aws eks update-kubeconfig --name chronos-dev --region af-south-1
kubectl get nodes
```

## 9. Pausing and removing dev

`terraform destroy` removes dev and stops most hourly charges. A few things are kept on purpose:

- The erasure ledger bucket uses S3 Object Lock in compliance mode (ADR-0014). Anything written there can't be deleted for 7 years, not even by root, so `destroy` leaves that bucket behind once it holds objects.
- The state bucket from step 6 isn't part of dev and stays.

## What isn't ready yet

- **Deploying the services:** the Kubernetes manifests and Argo CD apps (`infra/k8s/`) don't exist yet, so the steps above create the infrastructure but don't run Chronos Place on it.
- **Web certificates:** CloudFront uses AWS's default certificate until there's a domain. The `s3` module already takes `media_acm_cert_arn`, `assets_acm_cert_arn` and `assets_domain_aliases`. CloudFront certificates must be issued in us-east-1.
- **Separate accounts:** the design keeps the Health Vault in its own restricted account (`modules/org`, `modules/privatelink`). Dev runs everything in one account. Staging and prod should follow the account split before any real member data exists.
