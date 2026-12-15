################################################################################
# Module: msk
#
# Amazon MSK (Managed Streaming for Apache Kafka) cluster.
# Kafka is the async backbone for domain events (account.*, match.*, etc.).
# Health data is NEVER published to any Kafka topic (CLAUDE.md rule 3).
#
# Configuration:
#   - var.cluster_type picks MSK Serverless (scales automatically) or a small
#     provisioned cluster (fixed brokers, much cheaper at low traffic: dev)
#   - IAM authentication only (no plaintext SASL/SCRAM)
#   - Encryption in transit (TLS) and at rest (KMS)
#   - Broker logs shipped to CloudWatch Logs
#   - Private subnets only; no public access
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
    "chronos:module" = "msk"
    "chronos:env"    = var.env
  })

  cluster_name = "${var.prefix}-${var.env}-kafka"

  serverless  = var.cluster_type == "serverless"
  provisioned = var.cluster_type == "provisioned"

  # A provisioned cluster needs a broker count that is a multiple of its
  # subnets, so it uses the first broker_count subnets (one broker per zone).
  broker_subnet_ids = slice(var.subnet_ids, 0, min(var.broker_count, length(var.subnet_ids)))

  cluster_arn = local.serverless ? aws_msk_serverless_cluster.this[0].arn : aws_msk_cluster.this[0].arn
  # Topic and group ARNs share the cluster's name and id, under topic/ and group/.
  topic_arns = "${replace(local.cluster_arn, ":cluster/", ":topic/")}/*"
  group_arns = "${replace(local.cluster_arn, ":cluster/", ":group/")}/*"
}

# ---------------------------------------------------------------------------
# Security group
# ---------------------------------------------------------------------------
resource "aws_security_group" "msk" {
  #checkov:skip=CKV2_AWS_5:Attached to the serverless cluster's vpc_config or the provisioned cluster's broker_node_group_info, which Checkov does not follow
  name        = "${local.cluster_name}-sg"
  description = "MSK broker access from EKS pods"
  vpc_id      = var.vpc_id

  ingress {
    description     = "Kafka TLS (IAM auth) from application pods"
    from_port       = 9098
    to_port         = 9098
    protocol        = "tcp"
    security_groups = var.allowed_security_group_ids
  }

  tags = merge(local.common_tags, { Name = "${local.cluster_name}-sg" })
}

# ---------------------------------------------------------------------------
# CloudWatch log group for broker logs
# ---------------------------------------------------------------------------
resource "aws_cloudwatch_log_group" "broker_logs" {
  name              = "/aws/msk/${local.cluster_name}/broker-logs"
  retention_in_days = 365 # keep a year of logs (Checkov CKV_AWS_338)
  kms_key_id        = var.logs_kms_key_arn

  tags = local.common_tags
}

# ---------------------------------------------------------------------------
# MSK Serverless cluster (cluster_type = "serverless")
# ---------------------------------------------------------------------------
resource "aws_msk_serverless_cluster" "this" {
  count = local.serverless ? 1 : 0

  cluster_name = local.cluster_name

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = [aws_security_group.msk.id]
  }

  client_authentication {
    sasl {
      iam {
        enabled = true
      }
    }
  }

  tags = merge(local.common_tags, { Name = local.cluster_name })
}

# ---------------------------------------------------------------------------
# Provisioned MSK cluster (cluster_type = "provisioned")
# ---------------------------------------------------------------------------
resource "aws_msk_cluster" "this" {
  count = local.provisioned ? 1 : 0

  cluster_name           = local.cluster_name
  kafka_version          = var.kafka_version
  number_of_broker_nodes = var.broker_count

  broker_node_group_info {
    instance_type   = var.broker_instance_type
    client_subnets  = local.broker_subnet_ids
    security_groups = [aws_security_group.msk.id]

    storage_info {
      ebs_storage_info {
        volume_size = var.broker_volume_size_gb
      }
    }

    connectivity_info {
      public_access {
        type = "DISABLED"
      }
    }
  }

  client_authentication {
    unauthenticated = false

    sasl {
      iam = true
    }
  }

  encryption_info {
    encryption_at_rest_kms_key_arn = var.kms_key_arn

    encryption_in_transit {
      client_broker = "TLS"
      in_cluster    = true
    }
  }

  logging_info {
    broker_logs {
      cloudwatch_logs {
        enabled   = true
        log_group = aws_cloudwatch_log_group.broker_logs.name
      }
    }
  }

  tags = merge(local.common_tags, { Name = local.cluster_name })

  lifecycle {
    precondition {
      condition     = var.kms_key_arn != null
      error_message = "A provisioned cluster needs kms_key_arn for broker disk encryption."
    }
  }
}

# ---------------------------------------------------------------------------
# IAM policy document for producer/consumer access
# Services attach this policy to their task/pod roles.
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "kafka_producer" {
  statement {
    sid    = "KafkaProducer"
    effect = "Allow"
    actions = [
      "kafka-cluster:Connect",
      "kafka-cluster:AlterCluster",
      "kafka-cluster:DescribeCluster",
      "kafka-cluster:DescribeTopic",
      "kafka-cluster:CreateTopic",
      "kafka-cluster:WriteData",
      "kafka-cluster:WriteDataIdempotently",
    ]
    resources = [local.cluster_arn, local.topic_arns]
  }
}

data "aws_iam_policy_document" "kafka_consumer" {
  statement {
    sid    = "KafkaConsumer"
    effect = "Allow"
    actions = [
      "kafka-cluster:Connect",
      "kafka-cluster:DescribeCluster",
      "kafka-cluster:DescribeTopic",
      "kafka-cluster:DescribeGroup",
      "kafka-cluster:AlterGroup",
      "kafka-cluster:ReadData",
    ]
    resources = [local.cluster_arn, local.topic_arns, local.group_arns]
  }
}

resource "aws_iam_policy" "kafka_producer" {
  name        = "${local.cluster_name}-producer"
  description = "Allow Kafka producer access to ${local.cluster_name}"
  policy      = data.aws_iam_policy_document.kafka_producer.json
  tags        = local.common_tags
}

resource "aws_iam_policy" "kafka_consumer" {
  name        = "${local.cluster_name}-consumer"
  description = "Allow Kafka consumer access to ${local.cluster_name}"
  policy      = data.aws_iam_policy_document.kafka_consumer.json
  tags        = local.common_tags
}
