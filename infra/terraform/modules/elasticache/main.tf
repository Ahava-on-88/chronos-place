################################################################################
# Module: elasticache
#
# ElastiCache Serverless for Redis 7.
# Used for: session cache, rate-limit counters, feed cache, ranking features.
# Health data is NEVER stored in Redis (CLAUDE.md rule 3).
#
# Features:
#   - Serverless (scales automatically; no manual cluster sizing)
#   - Encryption in transit (TLS) and at rest (KMS)
#   - IAM sign-in (ADR-0033): no password exists anywhere; pods get short-lived
#     tokens from their own AWS role
#   - Private subnets only
################################################################################

terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

locals {
  common_tags = merge(var.tags, {
    "chronos:module" = "elasticache"
    "chronos:env"    = var.env
  })

  cache_name = "${var.prefix}-${var.env}-redis"
  app_user   = "${var.prefix}-${var.env}-redis-app"
}

# ---------------------------------------------------------------------------
# Security group
# ---------------------------------------------------------------------------
resource "aws_security_group" "redis" {
  #checkov:skip=CKV2_AWS_5:Attached to aws_elasticache_serverless_cache.security_group_ids, which Checkov does not follow
  name        = "${local.cache_name}-sg"
  description = "Allow Redis access from EKS application pods"
  vpc_id      = var.vpc_id

  ingress {
    description     = "Redis TLS from application pods"
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = var.allowed_security_group_ids
  }

  tags = merge(local.common_tags, { Name = "${local.cache_name}-sg" })
}

# ---------------------------------------------------------------------------
# Subnet group
# ---------------------------------------------------------------------------
resource "aws_elasticache_subnet_group" "this" {
  name        = "${local.cache_name}-subnet-group"
  subnet_ids  = var.subnet_ids
  description = "Subnet group for ${local.cache_name}"

  tags = local.common_tags
}

# ---------------------------------------------------------------------------
# ElastiCache Serverless Cache
# ---------------------------------------------------------------------------
resource "aws_elasticache_serverless_cache" "this" {
  engine = "redis"
  name   = local.cache_name

  cache_usage_limits {
    data_storage {
      maximum = var.max_data_storage_gb
      unit    = "GB"
    }
    ecpu_per_second {
      maximum = var.max_ecpu_per_second
    }
  }

  daily_snapshot_time      = "03:00"
  description              = "Chronos ${var.env} Redis cache"
  kms_key_id               = var.kms_key_arn
  major_engine_version     = "7"
  snapshot_retention_limit = var.env == "dev" ? 1 : 7

  security_group_ids = [aws_security_group.redis.id]
  subnet_ids         = var.subnet_ids

  user_group_id = aws_elasticache_user_group.this.id

  tags = merge(local.common_tags, { Name = local.cache_name })
}

# ---------------------------------------------------------------------------
# Users (ADR-0033): the default user is off; the app user signs in with IAM.
# An IAM user's id and name must be the same.
# ---------------------------------------------------------------------------
resource "aws_elasticache_user" "default" {
  user_id       = "${var.prefix}-${var.env}-redis-default"
  user_name     = "default"
  access_string = "off ~* &* -@all"
  engine        = "REDIS"
  passwords     = []
}

resource "aws_elasticache_user" "app" {
  user_id       = local.app_user
  user_name     = local.app_user
  access_string = "on ~* &* +@all -@dangerous"
  engine        = "REDIS"

  authentication_mode {
    type = "iam"
  }
}

resource "aws_elasticache_user_group" "this" {
  engine        = "REDIS"
  user_group_id = "${var.prefix}-${var.env}-redis-ug"
  user_ids      = [aws_elasticache_user.default.user_id, aws_elasticache_user.app.user_id]

  tags = local.common_tags

  lifecycle {
    ignore_changes = [user_ids]
  }
}

# ---------------------------------------------------------------------------
# Who may sign in (ADR-0033). Attach this policy to the AWS role of each
# service that uses Redis (gateway, identity, discovery, messaging).
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "connect" {
  statement {
    sid     = "RedisIamSignIn"
    actions = ["elasticache:Connect"]
    resources = [
      aws_elasticache_serverless_cache.this.arn,
      aws_elasticache_user.app.arn,
    ]
  }
}

resource "aws_iam_policy" "connect" {
  name        = "${local.cache_name}-connect"
  description = "Sign in to ${local.cache_name} as ${local.app_user} with IAM"
  policy      = data.aws_iam_policy_document.connect.json

  tags = local.common_tags
}
