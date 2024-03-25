from django.db import models

class UserProfile(models.Model):
    user = models.CharField(max_length=128)
    email = models.EmailField(unique=True)
    password = models.CharField(max_length=128)


class Site(models.Model):
    name = models.CharField(max_length=30, unique=True)
    description = models.TextField(max_length=300, blank=True)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    user_id = models.ForeignKey(UserProfile, on_delete=models.SET_NULL, null=True)


class Vlan(models.Model):
    name = models.CharField(max_length=50)
    description = models.TextField(max_length=300, blank=True)
    vlanid = models.PositiveIntegerField()


class Wifi(models.Model):
    name = models.CharField(max_length=50)
    description = models.TextField(max_length=300, blank=True)
    band_2_4_ghz = models.BooleanField(default=False)
    band_5_ghz = models.BooleanField(default=False)
    band_6_ghz = models.BooleanField(default=False)


class Network(models.Model):
    subnet = models.GenericIPAddressField(default='0.0.0.0')
    mask = models.PositiveSmallIntegerField(default='0')
    vlan_id = models.ForeignKey(Vlan, on_delete=models.CASCADE, null=True)
    wifi_ids = models.ManyToManyField(Wifi, blank=True)
    site_id = models.ForeignKey(Site, on_delete=models.SET_NULL, null=True)
    description = models.TextField(max_length=300, blank=True)
    dhcp_range_start = models.GenericIPAddressField(null=True, blank=True)
    dhcp_range_stop = models.GenericIPAddressField(null=True, blank=True) 


class Label(models.Model):
    name = models.CharField(max_length=30)
    description = models.TextField(max_length=300, blank=True)


class Host(models.Model):
    hostname = models.CharField(max_length=50)
    label_ids = models.ManyToManyField(Label, blank=True)
    description = models.TextField(max_length=300, blank=True)


class Interface(models.Model):
    name = models.CharField(max_length=30)
    ip = models.GenericIPAddressField(protocol='IPv4', unique=True)
    mac = models.CharField(max_length=17, unique=True)
    network_id = models.ForeignKey(Network, on_delete=models.SET_NULL, null=True)
    host_id =models.ForeignKey(Host, on_delete=models.SET_NULL, null=True)
    tagged = models.BooleanField(default=False)
    description = models.TextField(max_length=300, blank=True)