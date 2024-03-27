from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import HostSerializer
from api.models import Host
from rest_framework import status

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