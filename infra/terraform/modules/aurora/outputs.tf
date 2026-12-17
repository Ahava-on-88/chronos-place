output "cluster_id" {
  description = "Aurora cluster identifier."
  value       = aws_rds_cluster.this.id
}

output "cluster_endpoint" {
  description = "Writer endpoint for the Aurora cluster."
  value       = aws_rds_cluster.this.endpoint
}

output "reader_endpoint" {
  description = "Reader endpoint for the Aurora cluster."
  value       = aws_rds_cluster.this.reader_endpoint
}

output "cluster_arn" {
  description = "ARN of the Aurora cluster."
  value       = aws_rds_cluster.this.arn
}

output "security_group_id" {
  description = "Security group ID of the Aurora cluster."
  value       = aws_security_group.aurora.id
}

output "master_credentials_secret_arn" {
  description = "Secrets Manager secret ARN for the master credentials (managed and rotated by RDS; holds username and password)."
  value       = aws_rds_cluster.this.master_user_secret[0].secret_arn
}

output "database_name" {
  description = "Name of the initial database."
  value       = aws_rds_cluster.this.database_name
}

output "backup_vault_arn" {
  description = "AWS Backup vault ARN for this cluster."
  value       = aws_backup_vault.this.arn
}
