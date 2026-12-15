output "cluster_arn" {
  description = "MSK cluster ARN (serverless or provisioned)."
  value       = local.cluster_arn
}

output "bootstrap_brokers_iam" {
  description = "Bootstrap broker string for IAM authentication."
  value       = local.serverless ? aws_msk_serverless_cluster.this[0].bootstrap_brokers_sasl_iam : aws_msk_cluster.this[0].bootstrap_brokers_sasl_iam
}

output "security_group_id" {
  description = "Security group ID for the MSK cluster."
  value       = aws_security_group.msk.id
}

output "producer_policy_arn" {
  description = "IAM policy ARN to attach to producer service roles."
  value       = aws_iam_policy.kafka_producer.arn
}

output "consumer_policy_arn" {
  description = "IAM policy ARN to attach to consumer service roles."
  value       = aws_iam_policy.kafka_consumer.arn
}
