# The token comes from DIGITALOCEAN_TOKEN in your shell or a private ops workflow.
# It is deliberately not a variable: a token variable would be written into Terraform state.
provider "digitalocean" {}
