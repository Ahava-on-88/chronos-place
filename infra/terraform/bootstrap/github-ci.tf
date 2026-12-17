################################################################################
# GitHub Actions sign-in (OIDC) and the CI role
#
# GitHub Actions signs in to AWS with a short-lived token instead of stored
# access keys (CLAUDE.md rule 11). Only workflows on the main branch of the
# repository below can take the role, and the role can only push service
# images to the chronos/* ECR repositories. Terraform plan and apply stay
# with a person until a deploy pipeline is agreed.
################################################################################

variable "github_repository" {
  description = "GitHub repository allowed to use the CI role, as owner/name."
  type        = string
  default     = "Ahava-on-88/chronos-place"
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # GitHub's published certificate thumbprints. AWS now checks GitHub's
  # certificate itself, but older provider versions still require the list.
  thumbprint_list = [
    "6938fd4d98bab03faadb97b34396831e3780aea1",
    "1c58a3a8518e8759bf075b76b750d4f2df264fcd",
  ]
  tags = local.tags
}

data "aws_iam_policy_document" "ci_trust" {
  statement {
    sid     = "GitHubActionsOnMain"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "ci" {
  name                 = "chronos-ci-github-actions"
  description          = "Pushes service images from GitHub Actions on main"
  assume_role_policy   = data.aws_iam_policy_document.ci_trust.json
  max_session_duration = 3600
  tags                 = local.tags
}

data "aws_iam_policy_document" "ci_permissions" {
  statement {
    # GetAuthorizationToken has no resource-level permissions in IAM.
    sid       = "EcrSignIn"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "PushServiceImages"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = ["arn:${data.aws_partition.current.partition}:ecr:${local.region}:${local.account_id}:repository/chronos/*"]
  }
}

data "aws_partition" "current" {}

resource "aws_iam_role_policy" "ci" {
  name   = "push-service-images"
  role   = aws_iam_role.ci.id
  policy = data.aws_iam_policy_document.ci_permissions.json
}

output "ci_role_arn" {
  description = "Put this in envs/dev/terraform.tfvars as ci_role_arns."
  value       = aws_iam_role.ci.arn
}
