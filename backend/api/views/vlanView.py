from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import VlanSerializer
from api.models import Vlan, User, ValidationError
from rest_framework import status


class VlanView(APIView):
    def get(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            vlans = Vlan.objects.all().filter(user_obj.id)
            serializer = VlanSerializer(vlans, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def post(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            serializer = VlanSerializer(data=request.data)
            if serializer.is_valid():
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=user_obj.id)
                vlan = Vlan(**wannabe_saved_data)
                try:
                    vlan.full_clean()
                    vlan.save()
                    return Response(VlanSerializer(vlan).data, status=status.HTTP_201_CREATED)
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
            vlan_id = request.data.get('vlan_id')
            try:
                vlan = Vlan.objects.get(pk=vlan_id, user_id=user_obj.id)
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
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            vlan_id = request.data.get('vlan_id') 
            try:
                vlan = Vlan.objects.get(pk=vlan_id, user_id=user_obj.id)
            except Vlan.DoesNotExist:
                return Response({"error": "Vlan not found"}, status=status.HTTP_404_NOT_FOUND)
            vlan.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)