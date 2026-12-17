variable "prefix" { type = string }
variable "env" { type = string }
variable "vpc_id" { type = string }

variable "subnet_ids" {
  description = "Private subnet IDs for MSK brokers (at least 2 AZs)."
  type        = list(string)
}

variable "allowed_security_group_ids" {
  type    = list(string)
  default = []
}

variable "logs_kms_key_arn" {
  description = "KMS key ARN for CloudWatch Logs encryption."
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "cluster_type" {
  description = "\"serverless\" (MSK Serverless) or \"provisioned\" (fixed brokers; cheaper at low traffic)."
  type        = string
  default     = "serverless"

  validation {
    condition     = contains(["serverless", "provisioned"], var.cluster_type)
    error_message = "cluster_type must be \"serverless\" or \"provisioned\"."
  }
}

variable "kafka_version" {
  description = "Kafka version for a provisioned cluster."
  type        = string
  default     = "3.6.0"
}

variable "broker_instance_type" {
  description = "Broker instance type for a provisioned cluster."
  type        = string
  default     = "kafka.t3.small"
}

variable "broker_count" {
  description = "Brokers in a provisioned cluster; one per zone, at least 2."
  type        = number
  default     = 2

  validation {
    condition     = var.broker_count >= 2
    error_message = "A provisioned cluster needs at least 2 brokers."
  }
}

variable "broker_volume_size_gb" {
  description = "Disk per broker in a provisioned cluster, in GB."
  type        = number
  default     = 10
}

variable "kms_key_arn" {
  description = "KMS key ARN for broker disk encryption (required when provisioned)."
  type        = string
  default     = null
}
