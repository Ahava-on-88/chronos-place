################################################################################
# AWS Backup plan for this cluster: its own backup vault, a daily rule and a
# selection naming the cluster.
#
# Retention uses backup_retention_days, capped at 30 like the automated
# backups, so a restored backup is never older than the erasure window
# (ADR-0014, spec 4.4). After ANY Health Vault restore, replay the erasure
# ledger before traffic (docs/runbooks/vault-restore.md).
#
# No vault lock: a locked vault could hold a backup past an erasure request.
# The vault uses the cluster's own KMS key; Aurora recovery points keep the
# cluster's encryption.
################################################################################

data "aws_partition" "backup" {}

resource "aws_backup_vault" "this" {
  name        = "${local.cluster_id}-backup"
  kms_key_arn = var.kms_key_arn

  tags = local.common_tags
}

resource "aws_backup_plan" "this" {
  name = "${local.cluster_id}-daily"

  rule {
    rule_name         = "daily"
    target_vault_name = aws_backup_vault.this.name
    schedule          = var.aws_backup_schedule
    start_window      = 60
    completion_window = 180

    lifecycle {
      delete_after = var.backup_retention_days
    }
  }

  tags = local.common_tags
}

data "aws_iam_policy_document" "backup_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "${local.cluster_id}-backup"
  assume_role_policy = data.aws_iam_policy_document.backup_assume.json

  tags = local.common_tags
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:${data.aws_partition.backup.partition}:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "backup_restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:${data.aws_partition.backup.partition}:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_selection" "this" {
  name         = "${local.cluster_id}-cluster"
  plan_id      = aws_backup_plan.this.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_rds_cluster.this.arn]
}
