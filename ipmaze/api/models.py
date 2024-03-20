from django.db import models


class Network(models.Model):
    subnet = models.CharField(max_length=30)
    vlan_id = models.CharField(max_length=30)
    # wifi_id = models.CharField(max_length=30)
    # site_id = models.CharField(max_length=30)
    # description = models.CharField(max_length=30)
    # dhcp_range = models.CharField(max_length=30)