from api.models import Network
from rest_framework import serializers


class NetworkSerializer(serializers.Serializer):
    class Meta:
        model = Network
        fields = ['*']