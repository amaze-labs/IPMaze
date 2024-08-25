from django.db import models
from django.core.exceptions import ValidationError
from django.contrib.auth.models import User
from ipaddress import ip_network, ip_address

class Site(models.Model):
    name = models.CharField(max_length=30)
    description = models.TextField(max_length=300, blank=True)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)

    class Meta:
        unique_together = ('name', 'user_id',)

    def clean(self):
        super().clean()
        print(self)
        if self.latitude < -90 or self.latitude > 90:
            raise ValidationError({"latitude": "Latitude not valid"})
        if self.longitude < -180 or self.longitude > 180:
            raise ValidationError({"longitude": "Longitude not valid"})


class Vlan(models.Model):
    name = models.CharField(max_length=50)
    description = models.TextField(max_length=300, blank=True)
    vlanid = models.PositiveIntegerField()
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)
    def clean(self):
        super().clean()
        if self.vlanid < 1 or self.vlanid > 4095:
            raise ValidationError({"vlanid": "Vlanid not valid"})


class Wifi(models.Model):
    ssid = models.CharField(max_length=50)
    description = models.TextField(max_length=300, blank=True)
    band_2_4_ghz = models.BooleanField(default=False)
    band_5_ghz = models.BooleanField(default=False)
    band_6_ghz = models.BooleanField(default=False)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)


class Network(models.Model):
    subnet = models.GenericIPAddressField(default='0.0.0.0')
    mask = models.PositiveSmallIntegerField(default='0')
    vlan_id = models.ForeignKey(Vlan, on_delete=models.CASCADE, null=True, blank=True)
    wifi_ids = models.ManyToManyField(Wifi, blank=True)
    site_id = models.ForeignKey(Site, on_delete=models.SET_NULL, null=True)
    description = models.TextField(max_length=300, blank=True)
    dhcp_range_start = models.GenericIPAddressField(null=True, blank=True)
    dhcp_range_stop = models.GenericIPAddressField(null=True, blank=True)
    gateway = models.GenericIPAddressField(null=True, blank=True)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)

    def clean(self):
        super().clean()
        if self.mask < 0 or self.mask > 32:
            raise ValidationError({"mask": "Subnet mask not valid"})
        if self.dhcp_range_start and self.dhcp_range_stop:
            if self.dhcp_range_start >= self.dhcp_range_stop:
                raise ValidationError({
                    "dhcp_range_start": "dhcp_range_start must be less than dhcp_range_stop",
                    "dhcp_range_stop": "dhcp_range_stop must be greater than dhcp_range_start"
                })
            try:
                network = ip_network(f'{self.subnet}/{self.mask}')
            except:
                raise ValidationError({"mask": "Subnet mask not valid with this subnet"})
            if (ip_address(self.dhcp_range_start) not in network or 
                ip_address(self.dhcp_range_stop) not in network):
                raise ValidationError({
                    "dhcp_range_start": "DHCP range must be within the subnet",
                    "dhcp_range_stop": "DHCP range must be within the subnet"
                })


class Label(models.Model):
    name = models.CharField(max_length=30)
    description = models.TextField(max_length=300, blank=True)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)


class Host(models.Model):
    hostname = models.CharField(max_length=50)
    label_ids = models.ManyToManyField(Label, blank=True)
    description = models.TextField(max_length=300, blank=True)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)


class Interface(models.Model):
    name = models.CharField(max_length=30)
    ip = models.GenericIPAddressField(protocol='IPv4')
    mac = models.CharField(max_length=17)
    network_id = models.ForeignKey(Network, on_delete=models.SET_NULL, null=True)
    host_id = models.ForeignKey(Host, on_delete=models.SET_NULL, null=True)
    tagged = models.BooleanField(default=False)
    description = models.TextField(max_length=300, blank=True)
    user_id = models.ForeignKey(User, on_delete=models.CASCADE)

    class Meta:
        unique_together = ('ip', 'network_id',)

    def clean(self):
        super().clean()
        if self.network_id:
            network = ip_network(f'{self.network_id.subnet}/{self.network_id.mask}')
            if ip_address(self.ip) not in network:
                raise ValidationError({"ip": "IP must be within the network"})