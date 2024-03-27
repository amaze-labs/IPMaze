from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import WifiSerializer
from api.models import Wifi
from rest_framework import status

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