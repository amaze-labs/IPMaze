from api.models import Network
from rest_framework import serializers

from .models import *

class UserProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['id', 'username', 'email', 'password', 'user_id']

class SiteSerializer(serializers.ModelSerializer):
    class Meta:
        model = Site
        fields = ['id', 'name', 'description', 'latitude', 'longitude']

class VlanSerializer(serializers.ModelSerializer):
    class Meta:
        model = Vlan
        fields = ['id', 'name', 'description', 'vlanid', 'user_id']

class WifiSerializer(serializers.ModelSerializer):
    class Meta:
        model = Wifi
        fields = ['id', 'ssid', 'description', 'band_2_4_ghz', 'band_5_ghz', 'band_6_ghz', 'user_id']

class NetworkSerializer(serializers.ModelSerializer):
    class Meta:
        model = Network
        fields = ['id', 'subnet', 'mask', 'vlan_id', 'wifi_ids', 'site_id', 'description', 'dhcp_range_start', 'dhcp_range_stop', 'gateway', 'user_id']

    def create(self, validated_data):
        wifi_ids = validated_data.pop('wifi_ids')
        network = Network.objects.create(**validated_data)
        for wifi_id in wifi_ids:
            network.wifi_ids.add(wifi_id)
        return network
    
class LabelSerializer(serializers.ModelSerializer):
    class Meta:
        model = Label
        fields = ['id', 'name', 'description', 'user_id']

class HostSerializer(serializers.ModelSerializer):
    class Meta:
        model = Host
        fields = ['id', 'hostname', 'label_ids', 'description', 'user_id']

    def create(self, validated_data):
        label_ids = validated_data.pop('label_ids')
        host = Host.objects.create(**validated_data)
        for label_id in label_ids:
            host.label_ids.add(label_id)
        return host
    
class InterfaceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Interface
        fields = ['id', 'name', 'ip', 'mac', 'network_id', 'host_id', 'tagged', 'description', 'user_id']