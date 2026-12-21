output "aws_cloudfront_distribution_id" {
  description = "CloudFront distribution id for the app/API/stream edge."
  value       = aws_cloudfront_distribution.main.id
}

output "aws_cloudfront_domain_name" {
  description = "The CloudFront domain for the main distribution."
  value       = aws_cloudfront_distribution.main.domain_name
}

output "aws_files_distribution_id" {
  description = "CloudFront distribution id for private files/artifacts."
  value       = aws_cloudfront_distribution.files.id
}

output "aws_files_domain_name" {
  description = "The public hostname for signed private-file URLs."
  value       = local.files_domain
}

output "aws_staging_url" {
  description = "Staging hostname routed through CloudFront before cutover."
  value       = "https://${local.staging_domain}"
}

output "aws_origin_domain" {
  description = "Origin hostname served by the ALB for CloudFront."
  value       = local.origin_domain
}

output "aws_origin_alb_dns_name" {
  description = "The ALB DNS name for the origin target."
  value       = aws_lb.origin.dns_name
}

output "aws_bridge_instance_id" {
  description = "EC2 instance id of the bridge origin (use SSM Session Manager or Run Command)."
  value       = aws_instance.bridge.id
}

output "aws_data_volume_id" {
  description = "Encrypted EBS data volume id."
  value       = aws_ebs_volume.data.id
}

output "aws_app_bucket" {
  description = "S3 bucket for built UI assets (rsync/upload dist/ here and invalidate CloudFront)."
  value       = aws_s3_bucket.app.bucket
}

output "aws_files_bucket" {
  description = "S3 bucket for quarantined uploads and promoted objects."
  value       = aws_s3_bucket.files.bucket
}

output "aws_files_signing_key_parameter" {
  description = "SSM SecureString parameter holding the CloudFront signed-URL private key."
  value       = aws_ssm_parameter.files_signing_key.name
}

output "aws_files_signing_key_id_parameter" {
  description = "SSM parameter holding the CloudFront public key id."
  value       = aws_ssm_parameter.files_signing_key_id.name
}

output "aws_cutover_state" {
  description = "Whether Route 53 production DNS is managed to CloudFront."
  value       = var.cutover
}
