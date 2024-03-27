from rest_framework_swagger.views import get_swagger_view

from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework import status
from .serializers import *
from api.models import *

schema_view = get_swagger_view(title='IPMaze API')

class UserProfileView(APIView):
    def post(self, request):
        serializer = UserProfileSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class SiteView(APIView):
    def get(self, request):
        sites = Site.objects.all()
        serializer = SiteSerializer(sites, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def post(self, request):
        serializer = SiteSerializer(data=request.data)
        if serializer.is_valid():
            site = Site(**serializer.validated_data)
            try:
                site.full_clean()
                site.save()
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        site_id = request.data.get('site_id')
        try:
            site = Site.objects.get(pk=site_id)
        except Site.DoesNotExist:
            return Response({"error": "Site not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = SiteSerializer(instance=site, data=request.data, partial=True)
        if serializer.is_valid():
            updated_site = serializer.update(site, serializer.validated_data)
            print(updated_site.__dict__)
            try:
                updated_site.full_clean()
                updated_site.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def delete(self, request):
        site_id = request.data.get('site_id') 
        try:
            site = Site.objects.get(pk=site_id)
        except Site.DoesNotExist:
            return Response({"error": "Site not found"}, status=status.HTTP_404_NOT_FOUND)
        site.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class VlanView(APIView):
    def get(self, request):
        vlans = Vlan.objects.all()
        serializer = VlanSerializer(vlans, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def post(self, request):
        serializer = VlanSerializer(data=request.data)
        if serializer.is_valid():
            vlan = Vlan(**serializer.validated_data)
            try:
                vlan.full_clean()
                vlan.save()
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        vlan_id = request.data.get('vlan_id')
        try:
            vlan = Vlan.objects.get(pk=vlan_id)
        except Vlan.DoesNotExist:
            return Response({"error": "Vlan not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = VlanSerializer(instance=vlan, data=request.data, partial=True)
        if serializer.is_valid():
            updated_vlan = serializer.update(vlan, serializer.validated_data)
            try:
                updated_vlan.full_clean()
                updated_vlan.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        vlan_id = request.data.get('vlan_id') 
        try:
            vlan = Vlan.objects.get(pk=vlan_id)
        except Vlan.DoesNotExist:
            return Response({"error": "Vlan not found"}, status=status.HTTP_404_NOT_FOUND)
        vlan.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class WifiView(APIView):
    def get(self, request):
        wifis = Wifi.objects.all()
        serializer = WifiSerializer(wifis, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def post(self, request):
        serializer = WifiSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        wifi_id = request.data.get('wifi_id')
        try:
            wifi = Wifi.objects.get(pk=wifi_id)
        except Wifi.DoesNotExist:
            return Response({"error": "Wifi not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = WifiSerializer(instance=wifi, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        wifi_id = request.data.get('wifi_id') 
        try:
            wifi = Wifi.objects.get(pk=wifi_id)
        except Wifi.DoesNotExist:
            return Response({"error": "Wifi not found"}, status=status.HTTP_404_NOT_FOUND)
        wifi.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class NetworkView(APIView):
    def get(self, request):
        networks = Network.objects.all()
        serializer = NetworkSerializer(networks, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)
    
    def post(self, request):
        serializer = NetworkSerializer(data=request.data)
        if serializer.is_valid():
            wifi_ids_data = serializer.validated_data.pop('wifi_ids', [])
            network = Network(**serializer.validated_data)
            try:
                network.full_clean()
                network.save()
                for wifi_data in wifi_ids_data:
                    wifi, created = Wifi.objects.get_or_create(**wifi_data)
                    network.wifi_ids.add(wifi)
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def patch(self, request):
        network_id = request.data.get('network_id')
        try:
            network = Network.objects.get(pk=network_id)
        except Network.DoesNotExist:
            return Response({"error": "Network not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = NetworkSerializer(instance=network, data=request.data, partial=True)
        if serializer.is_valid():
            updated_network = serializer.update(network, serializer.validated_data)
            try:
                updated_network.full_clean()
                updated_network.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        network_id = request.data.get('network_id') 
        try:
            network = Network.objects.get(pk=network_id)
        except Network.DoesNotExist:
            return Response({"error": "Network not found"}, status=status.HTTP_404_NOT_FOUND)
        for wifi in network.wifi_ids.all():
            wifi.delete()
        network.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class LabelView(APIView):
    def get(self, request):
        labels = Label.objects.all()
        serializer = LabelSerializer(labels, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)
    
    def post(self, request):
        serializer = LabelSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        label_id = request.data.get('label_id')
        try:
            label = Label.objects.get(pk=label_id)
        except Label.DoesNotExist:
            return Response({"error": "Label not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = LabelSerializer(instance=label, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        label_id = request.data.get('label_id') 
        try:
            label = Label.objects.get(pk=label_id)
        except Label.DoesNotExist:
            return Response({"error": "Label not found"}, status=status.HTTP_404_NOT_FOUND)
        label.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class HostView(APIView):
    def get(self, request):
        hosts = Host.objects.all()
        serializer = HostSerializer(hosts, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)
    
    def post(self, request):
        serializer = HostSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        host_id = request.data.get('host_id')
        try:
            host = Host.objects.get(pk=host_id)
        except Host.DoesNotExist:
            return Response({"error": "Host not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = HostSerializer(instance=host, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        host_id = request.data.get('host_id') 
        try:
            host = Host.objects.get(pk=host_id)
        except Host.DoesNotExist:
            return Response({"error": "Host not found"}, status=status.HTTP_404_NOT_FOUND)
        host.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    

class InterfaceView(APIView):
    def get(self, request):
        interfaces = Interface.objects.all()
        serializer = InterfaceSerializer(interfaces, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)
    
    def post(self, request):
        serializer = InterfaceSerializer(data=request.data)
        if serializer.is_valid():
            interface = Interface(**serializer.validated_data)
            try:
                interface.full_clean()
                interface.save()
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def patch(self, request):
        interface_id = request.data.get('interface_id')
        try:
            interface = Interface.objects.get(pk=interface_id)
        except Interface.DoesNotExist:
            return Response({"error": "Interface not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = InterfaceSerializer(instance=interface, data=request.data, partial=True)
        if serializer.is_valid():
            updated_interface = serializer.update(interface, serializer.validated_data)
            try:
                updated_interface.full_clean()
                updated_interface.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            except ValidationError as e:
                return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        interface_id = request.data.get('interface_id') 
        try:
            interface = Interface.objects.get(pk=interface_id)
        except Interface.DoesNotExist:
            return Response({"error": "Interface not found"}, status=status.HTTP_404_NOT_FOUND)
        interface.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)