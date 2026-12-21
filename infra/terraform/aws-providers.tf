provider "aws" {
  # S3 buckets, IAM and SSM live near the origin and agents. CloudFront/ACM use the us-east-1 alias.
  region = var.aws_region
}

provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}

data "aws_caller_identity" "current" {}

locals {
  aws_zone_name  = var.aws_zone_name != "" ? var.aws_zone_name : replace(var.domain, "/^[^.]+\\./", "")
  staging_domain = var.staging_domain != "" ? var.staging_domain : "next.${var.domain}"
  origin_domain  = var.origin_domain != "" ? var.origin_domain : "origin.${var.domain}"
  files_domain   = var.files_domain != "" ? var.files_domain : "files.${var.domain}"
  aws_tags = {
    Project   = "aviary"
    ManagedBy = "terraform"
    Component = "delivery"
  }
  app_bucket_name   = "${var.name}-app-${data.aws_caller_identity.current.account_id}"
  files_bucket_name = "${var.name}-files-${data.aws_caller_identity.current.account_id}"
}
