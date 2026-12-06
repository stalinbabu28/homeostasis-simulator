terraform {
  required_version = ">= 1.10, < 2.0"
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}
provider "aws" {
  region = "ap-southeast-2"
}
resource "aws_ecr_repository" "image" {
  for_each             = toset(["web", "explainer"])
  name                 = "homeosim/${each.key}"
  force_delete         = true
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
}
