# AWS delivery architecture in front of the origin:
#   Route 53 / ACM / CloudFront (app shell from S3, API+SSE+WSS from the origin ALB/VM)
#   + a separate CloudFront hostname for private URLs/documents/artifacts backed by S3.
# Cutover is explicit (`cutover = true`); until then the production A record is untouched.

data "aws_route53_zone" "public" {
  name         = "${local.aws_zone_name}."
  private_zone = false
}

# ---------------------------------------------------------------------------------------------
# S3: immutable built UI + private files (uploads quarantine -> promoted objects)

resource "aws_s3_bucket" "app" {
  bucket        = local.app_bucket_name
  force_destroy = false
  tags          = merge(local.aws_tags, { Name = local.app_bucket_name })
}

resource "aws_s3_bucket_public_access_block" "app" {
  bucket                  = aws_s3_bucket.app.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "app" {
  bucket = aws_s3_bucket.app.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "app" {
  bucket = aws_s3_bucket.app.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "app" {
  bucket = aws_s3_bucket.app.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket" "files" {
  bucket        = local.files_bucket_name
  force_destroy = false
  tags          = merge(local.aws_tags, { Name = local.files_bucket_name })
}

resource "aws_s3_bucket_public_access_block" "files" {
  bucket                  = aws_s3_bucket.files.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.files.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_cors_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["PUT", "GET", "HEAD"]
    allowed_origins = ["https://${var.domain}", "https://${local.staging_domain}"]
    expose_headers  = ["ETag", "x-amz-checksum-sha256"]
    max_age_seconds = 3000
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    id     = "expire-quarantine-uploads"
    status = "Enabled"
    filter {
      prefix = "uploads/"
    }
    expiration {
      days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
  }
}

# ---------------------------------------------------------------------------------------------
# CloudFront origin access controls and policies

resource "aws_cloudfront_origin_access_control" "app" {
  provider                          = aws.us_east_1
  name                              = "${var.name}-app-oac"
  description                       = "Aviary app assets from S3"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_origin_access_control" "files" {
  provider                          = aws.us_east_1
  name                              = "${var.name}-files-oac"
  description                       = "Aviary private files from S3"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_cache_policy" "dynamic" {
  provider    = aws.us_east_1
  name        = "${var.name}-dynamic"
  comment     = "No caching for API, events, WebSocket upgrades and the app shell"
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = 0
  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_cache_policy" "assets" {
  provider    = aws.us_east_1
  name        = "${var.name}-immutable-assets"
  comment     = "Hashed app assets and immutable private object versions"
  min_ttl     = 0
  default_ttl = 86400
  max_ttl     = 31536000
  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true
  }
}

data "aws_cloudfront_origin_request_policy" "api" {
  provider = aws.us_east_1
  name     = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_response_headers_policy" "app" {
  provider = aws.us_east_1
  name     = "${var.name}-app-security"
  comment  = "Security headers for the app origin and S3 app shell"
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
    content_security_policy {
      content_security_policy = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
      override                = true
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "files" {
  provider = aws.us_east_1
  name     = "${var.name}-files-headers"
  comment  = "CORS + security headers for private files; framing is allowed for sandboxed artifact readers"
  cors_config {
    access_control_allow_credentials = false
    access_control_allow_headers {
      items = ["*"]
    }
    access_control_allow_methods {
      items = ["GET", "HEAD", "OPTIONS"]
    }
    access_control_allow_origins {
      items = ["https://${var.domain}", "https://${local.staging_domain}"]
    }
    access_control_expose_headers {
      items = ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Content-Type"]
    }
    origin_override = false
  }
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = false
      override                   = true
    }
    content_type_options {
      override = true
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
  }
}

# ---------------------------------------------------------------------------------------------
# CloudFront signed URL key pair for private files (stored in SSM, never printed in outputs)

resource "tls_private_key" "files_signing" {
  algorithm = "RSA"
  rsa_bits  = 2048
  lifecycle {
    replace_triggered_by = [terraform_data.files_signing_rotation]
  }
}

resource "terraform_data" "files_signing_rotation" {
  input = var.rotate_files_signing_key
}

resource "aws_cloudfront_public_key" "files" {
  provider    = aws.us_east_1
  name        = "${var.name}-files-signing-${substr(sha256(tls_private_key.files_signing.public_key_pem), 0, 8)}"
  encoded_key = tls_private_key.files_signing.public_key_pem
  comment     = "Aviary private files signed URL key"
}

resource "aws_cloudfront_key_group" "files" {
  provider = aws.us_east_1
  name     = "${var.name}-files-signing"
  items    = [aws_cloudfront_public_key.files.id]
}

resource "aws_ssm_parameter" "files_signing_key" {
  name        = "/${var.name}/delivery/cloudfront-signing-key"
  description = "PEM private key for CloudFront signed URLs on ${local.files_domain}"
  type        = "SecureString"
  value       = tls_private_key.files_signing.private_key_pem
  tags        = local.aws_tags
}

resource "aws_ssm_parameter" "files_signing_key_id" {
  name        = "/${var.name}/delivery/cloudfront-key-pair-id"
  description = "CloudFront public key id for ${local.files_domain}"
  type        = "String"
  value       = aws_cloudfront_public_key.files.id
  tags        = local.aws_tags
}

# ---------------------------------------------------------------------------------------------
# ACM certificate (us-east-1) + validation

resource "aws_acm_certificate" "delivery" {
  provider                  = aws.us_east_1
  domain_name               = var.domain
  subject_alternative_names = [local.staging_domain, local.files_domain]
  validation_method         = "DNS"
  tags                      = local.aws_tags
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cert_validation" {
  for_each = {
    for option in aws_acm_certificate.delivery.domain_validation_options : option.domain_name => {
      name   = option.resource_record_name
      record = option.resource_record_value
      type   = option.resource_record_type
    }
  }
  allow_overwrite = true
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  zone_id         = data.aws_route53_zone.public.zone_id
}

resource "aws_acm_certificate_validation" "delivery" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.delivery.arn
  validation_record_fqdns = [for record in aws_route53_record.cert_validation : record.fqdn]
}

# ---------------------------------------------------------------------------------------------
# CloudFront distributions

resource "aws_cloudfront_distribution" "main" {
  provider            = aws.us_east_1
  enabled             = true
  is_ipv6_enabled     = true
  default_root_object = "index.html"
  aliases             = [var.domain, local.staging_domain]
  comment             = "Aviary delivery edge: app shell, API, events and WebSocket runtime channel"
  price_class         = var.aws_cloudfront_price_class
  tags                = local.aws_tags

  origin {
    domain_name              = aws_s3_bucket.app.bucket_regional_domain_name
    origin_id                = "s3-app"
    origin_access_control_id = aws_cloudfront_origin_access_control.app.id
  }

  origin {
    domain_name = local.origin_domain
    origin_id   = "api-origin"
    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = var.origin_read_timeout
      origin_keepalive_timeout = var.origin_keepalive_timeout
    }
    custom_header {
      name  = "X-Aviary-Edge"
      value = "cloudfront"
    }
  }

  default_cache_behavior {
    target_origin_id           = "s3-app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.dynamic.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  ordered_cache_behavior {
    path_pattern               = "/assets/*"
    target_origin_id           = "s3-app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.assets.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  ordered_cache_behavior {
    path_pattern               = "/api/events"
    target_origin_id           = "api-origin"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = false
    cache_policy_id            = aws_cloudfront_cache_policy.dynamic.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  ordered_cache_behavior {
    path_pattern               = "/api/runtimes/*"
    target_origin_id           = "api-origin"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = false
    cache_policy_id            = aws_cloudfront_cache_policy.dynamic.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "api-origin"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.dynamic.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  ordered_cache_behavior {
    path_pattern               = "/healthz"
    target_origin_id           = "api-origin"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = false
    cache_policy_id            = aws_cloudfront_cache_policy.dynamic.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.api.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.app.id
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.delivery.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

resource "aws_cloudfront_distribution" "files" {
  provider        = aws.us_east_1
  enabled         = true
  is_ipv6_enabled = true
  aliases         = [local.files_domain]
  comment         = "Aviary private attachments, documents and artifacts (signed URLs only)"
  price_class     = var.aws_cloudfront_price_class
  tags            = local.aws_tags

  origin {
    domain_name              = aws_s3_bucket.files.bucket_regional_domain_name
    origin_id                = "s3-files"
    origin_access_control_id = aws_cloudfront_origin_access_control.files.id
  }

  default_cache_behavior {
    target_origin_id           = "s3-files"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.assets.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.files.id
    trusted_key_groups         = [aws_cloudfront_key_group.files.id]
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.delivery.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

# ---------------------------------------------------------------------------------------------
# Bucket policies: CloudFront OAC reads; direct IAM access for the bridge upload flow

data "aws_iam_policy_document" "app_bucket" {
  statement {
    sid       = "AllowCloudFrontOAC"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.app.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.main.arn]
    }
  }
}

data "aws_iam_policy_document" "files_bucket" {
  statement {
    sid       = "AllowCloudFrontFilesOAC"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.files.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.files.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "app" {
  bucket = aws_s3_bucket.app.id
  policy = data.aws_iam_policy_document.app_bucket.json
  depends_on = [
    aws_s3_bucket_public_access_block.app,
  ]
}

resource "aws_s3_bucket_policy" "files" {
  bucket = aws_s3_bucket.files.id
  policy = data.aws_iam_policy_document.files_bucket.json
  depends_on = [
    aws_s3_bucket_public_access_block.files,
  ]
}

# ---------------------------------------------------------------------------------------------
# Route 53 records (origin direct; staging/files via CloudFront; production only on cutover)

resource "aws_route53_record" "staging_a" {
  count           = var.manage_aws_dns ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = local.staging_domain
  type            = "A"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.main.domain_name
    zone_id                = aws_cloudfront_distribution.main.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "staging_aaaa" {
  count           = var.manage_aws_dns ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = local.staging_domain
  type            = "AAAA"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.main.domain_name
    zone_id                = aws_cloudfront_distribution.main.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "files_a" {
  count           = var.manage_aws_dns ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = local.files_domain
  type            = "A"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.files.domain_name
    zone_id                = aws_cloudfront_distribution.files.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "files_aaaa" {
  count           = var.manage_aws_dns ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = local.files_domain
  type            = "AAAA"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.files.domain_name
    zone_id                = aws_cloudfront_distribution.files.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "production_a" {
  count           = var.cutover ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = var.domain
  type            = "A"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.main.domain_name
    zone_id                = aws_cloudfront_distribution.main.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "production_aaaa" {
  count           = var.cutover ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = var.domain
  type            = "AAAA"
  allow_overwrite = true
  alias {
    name                   = aws_cloudfront_distribution.main.domain_name
    zone_id                = aws_cloudfront_distribution.main.hosted_zone_id
    evaluate_target_health = false
  }
}
