output "endpoint" {
  description = "Redis serverless cache endpoint."
  value       = aws_elasticache_serverless_cache.this.endpoint[0].address
}

output "port" {
  description = "Redis port."
  value       = aws_elasticache_serverless_cache.this.endpoint[0].port
}

output "security_group_id" {
  description = "Security group ID for the Redis cluster."
  value       = aws_security_group.redis.id
}

output "cache_name" {
  description = "Serverless cache name, for REDIS_IAM_CACHE_NAME."
  value       = aws_elasticache_serverless_cache.this.name
}

output "app_user" {
  description = "IAM user the services sign in as, for REDIS_IAM_USER."
  value       = aws_elasticache_user.app.user_name
}

output "connect_policy_arn" {
  description = "IAM policy to attach to each Redis-using service's AWS role."
  value       = aws_iam_policy.connect.arn
}
