from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import HostSerializer
from api.models import Host, User, ValidationError
from rest_framework import status

class HostView(APIView):
    def get(self, request):
        if request.user.is_authenticated:
            hosts = Host.objects.all().filter(user_id=request.user.id)
            serializer = HostSerializer(hosts, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def post(self, request):
        serializer = HostSerializer(data=request.data)
        if request.user.is_authenticated:
            if serializer.is_valid():
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=request.user.id)
                host = Host(**wannabe_saved_data)
                try:
                    host.full_clean()
                    host.save()
                    return Response(HostSerializer(host).data, status=status.HTTP_201_CREATED)
                except ValidationError as e:
                    return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def patch(self, request):
        if request.user.is_authenticated:
            host_id = request.data.get('host_id')
            try:
                host = Host.objects.get(pk=host_id, user_id=request.user.id)
            except Host.DoesNotExist:
                return Response({"error": "Host not found"}, status=status.HTTP_404_NOT_FOUND)
            serializer = HostSerializer(instance=host, data=request.data, partial=True)
            if serializer.is_valid():
                serializer.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        if request.user.is_authenticated:
            host_id = request.data.get('host_id') 
            try:
                host = Host.objects.get(pk=host_id, user_id=request.user.id)
            except Host.DoesNotExist:
                return Response({"error": "Host not found"}, status=status.HTTP_404_NOT_FOUND)
            host.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)