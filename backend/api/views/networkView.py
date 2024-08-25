from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import NetworkSerializer
from api.models import Network, Wifi, User, ValidationError
from rest_framework import status

class NetworkView(APIView):
    def get(self, request):
        if request.user.is_authenticated:
            networks = Network.objects.all().filter(user_id=request.user.id)
            serializer = NetworkSerializer(networks, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def post(self, request):
        if request.user.is_authenticated:
            serializer = NetworkSerializer(data=request.data)
            if serializer.is_valid():
                wifi_ids_data = serializer.validated_data.pop('wifi_ids', [])
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=request.user.id)
                network = Network(**wannabe_saved_data)
                try:
                    network.full_clean()
                    network.save()
                    for wifi_data in wifi_ids_data:
                        wifi, created = Wifi.objects.get_or_create(wifi_data)
                        network.wifi_ids.add(wifi)
                    return Response(NetworkSerializer(network).data, status=status.HTTP_201_CREATED)
                except ValidationError as e:
                    return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def patch(self, request):
        if request.user.is_authenticated:
            network_id = request.data.get('network_id')
            try:
                network = Network.objects.get(pk=network_id, user_id=request.user.id)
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
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        if request.user.is_authenticated:
            network_id = request.data.get('network_id') 
            try:
                network = Network.objects.get(pk=network_id, user_id=request.user.id)
            except Network.DoesNotExist:
                return Response({"error": "Network not found"}, status=status.HTTP_404_NOT_FOUND)
            for wifi in network.wifi_ids.all():
                wifi.delete()
            network.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)