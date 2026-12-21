# The token comes from DIGITALOCEAN_TOKEN (your shell or the terraform-plan workflow's secret).
# It is deliberately not a variable: a token variable would be written into Terraform state.
provider "digitalocean" {}
