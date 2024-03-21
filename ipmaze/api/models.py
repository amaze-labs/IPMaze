from django.db import models


class Vlan(models.Model):
    name = models.CharField(max_length=50)
    description = models.TextField(max_length=300)
    vlanid = models.PositiveIntegerField()

    def __str__(self): return self.name

class Wifi(models.Model):
    BAND_SET = {
        "2": "2,4 GHz",
        "5": "5 GHz",
        "A": "All",
    }
    name = models.CharField(max_length=50)
    description = models.TextField(max_length=300)
    band = models.CharField(max_length=1, choices=BAND_SET, default=None)

    def __str__(self): return self.name

class Site(models.Model):
    name = models.CharField(max_length=30)
    description = models.TextField(max_length=300)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    # ToDo: userid

    def __str__(self): return self.name

class Network(models.Model):
    subnet = models.CharField(max_length=30)
    vlan_id = models.ForeignKey(Vlan, on_delete=models.SET_NULL, null=True)
    wifi_id = models.ForeignKey(Wifi, on_delete=models.SET_NULL, null=True)
    site_id = models.ForeignKey(Site, on_delete=models.SET_NULL, null=True)
    description = models.TextField(max_length=300, default=" ")
    # dhcp_range = models.CharField(max_length=30)

class Label(models.Model):
    name = models.CharField(max_length=30)
    description = models.TextField(max_length=300, default=" ")

    def __str__(self): return self.name

class Host(models.Model):
    hostname = models.CharField(max_length=50)
    label = models.ForeignKey(Label, on_delete=models.SET_NULL, null=True)
    description = models.TextField(max_length=300, default=" ")

    def __str__(self): return self.hostname

class Interface(models.Model):
    ip = models.GenericIPAddressField(protocol='IPv4', unique=True)
    mac = models.CharField(max_length=17, unique=True)
    networkid = models.ForeignKey(Network, on_delete=models.SET_NULL, null=True)
    hostid =models.ForeignKey(Host, on_delete=models.SET_NULL, null=True)
    name = models.CharField(max_length=30)
    tagged = models.BooleanField(default=False)