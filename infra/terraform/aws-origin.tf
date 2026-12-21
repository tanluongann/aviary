# Full-AWS origin: a small EC2 VM behind an ALB, with a dedicated EBS data volume. CloudFront connects
# to origin.aviary.example.com (the ALB) over HTTPS with an ACM certificate; Caddy is no longer needed.
# WebSocket works through an ALB custom origin (CloudFront VPC origins do not support WebSockets).

data "aws_availability_zones" "available" {
  state = "available"
}

resource "aws_vpc" "origin" {
  cidr_block           = "10.42.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = merge(local.aws_tags, { Name = "${var.name}-vpc" })
}

resource "aws_subnet" "origin_public" {
  count                   = 2
  vpc_id                  = aws_vpc.origin.id
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  cidr_block              = cidrsubnet("10.42.0.0/16", 8, count.index)
  map_public_ip_on_launch = true
  tags                    = merge(local.aws_tags, { Name = "${var.name}-public-${count.index}" })
}

resource "aws_internet_gateway" "origin" {
  vpc_id = aws_vpc.origin.id
  tags   = merge(local.aws_tags, { Name = "${var.name}-igw" })
}

resource "aws_route_table" "origin_public" {
  vpc_id = aws_vpc.origin.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.origin.id
  }
  tags = merge(local.aws_tags, { Name = "${var.name}-public" })
}

resource "aws_route_table_association" "origin_public" {
  count          = 2
  subnet_id      = aws_subnet.origin_public[count.index].id
  route_table_id = aws_route_table.origin_public.id
}

resource "aws_security_group" "origin_alb" {
  name        = "${var.name}-origin-alb"
  description = "Aviary origin ALB: HTTPS only from CloudFront origin-facing addresses"
  vpc_id      = aws_vpc.origin.id
  tags        = local.aws_tags
}

resource "aws_security_group" "origin_vm" {
  name        = "${var.name}-origin-vm"
  description = "Aviary origin VM: bridge port only from the origin ALB"
  vpc_id      = aws_vpc.origin.id
  tags        = local.aws_tags
}

resource "aws_vpc_security_group_ingress_rule" "origin_alb_cloudfront" {
  security_group_id = aws_security_group.origin_alb.id
  description       = "CloudFront origin-facing HTTPS"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
}

resource "aws_vpc_security_group_ingress_rule" "origin_vm_bridge" {
  security_group_id            = aws_security_group.origin_vm.id
  description                  = "Bridge port from the origin ALB only"
  from_port                    = 4173
  to_port                      = 4173
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.origin_alb.id
}

resource "aws_vpc_security_group_egress_rule" "origin_alb_all" {
  security_group_id = aws_security_group.origin_alb.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "origin_vm_all" {
  security_group_id = aws_security_group.origin_vm.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

# Regional ACM certificate for the ALB listener (CloudFront's ACM cert lives in us-east-1).
resource "aws_acm_certificate" "origin" {
  domain_name       = local.origin_domain
  validation_method = "DNS"
  tags              = local.aws_tags
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "origin_cert_validation" {
  for_each = {
    for option in aws_acm_certificate.origin.domain_validation_options : option.domain_name => {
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

resource "aws_acm_certificate_validation" "origin" {
  certificate_arn         = aws_acm_certificate.origin.arn
  validation_record_fqdns = [for record in aws_route53_record.origin_cert_validation : record.fqdn]
}

resource "aws_lb" "origin" {
  name                       = "${var.name}-origin"
  load_balancer_type         = "application"
  internal                   = false
  security_groups            = [aws_security_group.origin_alb.id]
  subnets                    = aws_subnet.origin_public[*].id
  idle_timeout               = 300
  enable_deletion_protection = false
  tags                       = local.aws_tags
}

resource "aws_lb_target_group" "origin" {
  name                 = "${var.name}-origin-4173"
  port                 = 4173
  protocol             = "HTTP"
  vpc_id               = aws_vpc.origin.id
  deregistration_delay = 30

  health_check {
    enabled             = true
    path                = "/healthz"
    protocol            = "HTTP"
    port                = "traffic-port"
    matcher             = "200"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
  tags = local.aws_tags
}

resource "aws_lb_listener" "origin_https" {
  load_balancer_arn = aws_lb.origin.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.origin.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.origin.arn
  }
}

resource "aws_route53_record" "alb_origin" {
  count           = var.manage_aws_dns ? 1 : 0
  zone_id         = data.aws_route53_zone.public.zone_id
  name            = local.origin_domain
  type            = "A"
  allow_overwrite = true
  alias {
    name                   = aws_lb.origin.dns_name
    zone_id                = aws_lb.origin.zone_id
    evaluate_target_health = true
  }
}

data "aws_ssm_parameter" "ubuntu_ami" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "bridge" {
  name               = "${var.name}-bridge-vm"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
  tags               = local.aws_tags
}

resource "aws_iam_role_policy_attachment" "bridge_ssm" {
  role       = aws_iam_role.bridge.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "bridge_delivery" {
  name   = "${var.name}-bridge-vm-delivery"
  role   = aws_iam_role.bridge.id
  policy = data.aws_iam_policy_document.bridge_vm.json
}

data "aws_iam_policy_document" "bridge_vm" {
  statement {
    actions = ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts", "s3:PutObjectTagging", "s3:GetObjectTagging"]
    resources = [
      "${aws_s3_bucket.files.arn}/uploads/*",
      "${aws_s3_bucket.files.arn}/objects/*",
    ]
  }
  statement {
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/${var.name}/delivery/*"]
  }
  # Sign-in email leaves through SES on the verified identity in ses_region. Only sending is allowed;
  # the identity itself is managed in AWS, never by the application.
  statement {
    sid       = "SendSignInEmail"
    actions   = ["ses:SendEmail"]
    resources = ["arn:aws:ses:${var.ses_region}:${data.aws_caller_identity.current.account_id}:identity/*"]
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_instance_profile" "bridge" {
  name = "${var.name}-bridge-vm"
  role = aws_iam_role.bridge.name
  tags = local.aws_tags
}

resource "aws_ebs_volume" "data" {
  availability_zone = aws_subnet.origin_public[0].availability_zone
  size              = var.origin_volume_size_gb
  type              = "gp3"
  encrypted         = true
  tags              = merge(local.aws_tags, { Name = "${var.name}-data", AviaryData = "true" })
}

resource "aws_instance" "bridge" {
  ami                         = data.aws_ssm_parameter.ubuntu_ami.value
  instance_type               = var.origin_instance_type
  subnet_id                   = aws_subnet.origin_public[0].id
  vpc_security_group_ids      = [aws_security_group.origin_vm.id]
  iam_instance_profile        = aws_iam_instance_profile.bridge.name
  associate_public_ip_address = true
  root_block_device {
    volume_size           = 20
    volume_type           = "gp3"
    encrypted             = true
    delete_on_termination = true
  }
  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required"
  }
  tags = merge(local.aws_tags, { Name = "${var.name}-origin" })
  user_data = templatefile("${path.module}/origin-cloud-init.yaml.tftpl", {
    volume_id        = aws_ebs_volume.data.id
    files_bucket     = aws_s3_bucket.files.bucket
    aws_region       = var.aws_region
    files_domain     = local.files_domain
    domain           = var.domain
    name             = var.name
    admin_email_line = var.admin_email != "" ? "AVIARY_BOOTSTRAP_ADMIN_EMAIL=${var.admin_email}" : ""
  })
  depends_on = [aws_iam_role_policy_attachment.bridge_ssm, aws_iam_role_policy.bridge_delivery]
}

resource "aws_volume_attachment" "data" {
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.data.id
  instance_id = aws_instance.bridge.id
}

resource "aws_lb_target_group_attachment" "bridge" {
  target_group_arn = aws_lb_target_group.origin.arn
  target_id        = aws_instance.bridge.id
  port             = 4173
}
