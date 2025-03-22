from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import InterfaceSerializer
from api.models import Interface, User, ValidationError
from rest_framework import status

class InterfaceView(APIView):
    def get(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            interfaces = Interface.objects.all().filter(user_id=user_obj.id)
            serializer = InterfaceSerializer(interfaces, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def post(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            serializer = InterfaceSerializer(data=request.data)
            if serializer.is_valid():
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=user_obj.id)
                interface = Interface(**wannabe_saved_data)
                try:
                    interface.full_clean()
                    interface.save()
                    return Response(InterfaceSerializer(interface).data, status=status.HTTP_201_CREATED)
                except ValidationError as e:
                    return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def patch(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            interface_id = request.data.get('interface_id')
            try:
                interface = Interface.objects.get(pk=interface_id, user_id=user_obj.id)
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
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            interface_id = request.data.get('interface_id') 
            try:
                interface = Interface.objects.get(pk=interface_id, user_id=user_obj.id)
            except Interface.DoesNotExist:
                return Response({"error": "Interface not found"}, status=status.HTTP_404_NOT_FOUND)
            interface.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)