# AWS delivery layer in front of the origin droplet. The edge is optional while the delivery
# architecture is being built: nothing here changes the production DNS record until `cutover` is true.

variable "aws_region" {
  description = "Region for the S3 buckets and IAM/service parameters (CloudFront and ACM use us-east-1)."
  type        = string
  default     = "ap-southeast-1"
  validation {
    condition     = can(regex("^[a-z]{2}-[a-z]+-[0-9]$", var.aws_region))
    error_message = "aws_region must be an AWS region slug."
  }
}

variable "ses_region" {
  description = "Region of the verified SES identity that sends sign-in email (can differ from the origin's region)."
  type        = string
  default     = "ap-northeast-1"
  validation {
    condition     = can(regex("^[a-z]{2}-[a-z]+-[0-9]$", var.ses_region))
    error_message = "ses_region must be an AWS region slug."
  }
}

variable "aws_zone_name" {
  description = "Route 53 hosted zone for the public domain. Empty derives it by dropping the first label of `domain`."
  type        = string
  default     = ""
}

variable "staging_domain" {
  description = "CloudFront alias used to verify the new delivery path before cutover. Empty derives next.<domain>."
  type        = string
  default     = ""
}

variable "origin_domain" {
  description = "Direct origin hostname CloudFront connects to (Caddy serves it directly). Empty derives origin.<domain>."
  type        = string
  default     = ""
}

variable "files_domain" {
  description = "Separate CloudFront hostname for private attachments, documents and artifacts. Empty derives files.<domain>."
  type        = string
  default     = ""
}

variable "cutover" {
  description = "When true, Route 53 points the production domain at CloudFront (with allow_overwrite). Leave false while building/testing."
  type        = bool
  default     = false
}

variable "aws_cloudfront_price_class" {
  description = "CloudFront price class. PriceClass_All is the default; PriceClass_200 / PriceClass_100 can reduce cost."
  type        = string
  default     = "PriceClass_All"
  validation {
    condition     = contains(["PriceClass_100", "PriceClass_200", "PriceClass_All"], var.aws_cloudfront_price_class)
    error_message = "aws_cloudfront_price_class must be PriceClass_100, PriceClass_200 or PriceClass_All."
  }
}

variable "origin_read_timeout" {
  description = "Seconds CloudFront waits for an origin response (1-60). Long enough for SSE heartbeats and cold reads."
  type        = number
  default     = 60
  validation {
    condition     = var.origin_read_timeout >= 1 && var.origin_read_timeout <= 60
    error_message = "origin_read_timeout must be between 1 and 60 seconds."
  }
}

variable "origin_keepalive_timeout" {
  description = "Seconds CloudFront keeps an idle origin connection (1-60)."
  type        = number
  default     = 60
  validation {
    condition     = var.origin_keepalive_timeout >= 1 && var.origin_keepalive_timeout <= 60
    error_message = "origin_keepalive_timeout must be between 1 and 60 seconds."
  }
}

variable "manage_aws_dns" {
  description = "Create the staging, origin, files and optional cutover records in Route 53."
  type        = bool
  default     = true
}

variable "origin_instance_type" {
  description = "EC2 instance type for the bridge origin (ARM64 by default)."
  type        = string
  default     = "t4g.small"
}

variable "origin_volume_size_gb" {
  description = "Size of the encrypted EBS data volume for the bridge origin."
  type        = number
  default     = 20
  validation {
    condition     = var.origin_volume_size_gb >= 10
    error_message = "origin_volume_size_gb must be at least 10 GB."
  }
}

variable "rotate_files_signing_key" {
  description = "Change to a new value to rotate the CloudFront signed-url key pair for private files."
  type        = string
  default     = "1"
}
