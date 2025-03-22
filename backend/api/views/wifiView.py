from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import WifiSerializer
from api.models import Wifi, User, ValidationError
from rest_framework import status

class WifiView(APIView):
    def get(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            wifis = Wifi.objects.all().filter(user_id=user_obj.id)
            serializer = WifiSerializer(wifis, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def post(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            serializer = WifiSerializer(data=request.data)
            if serializer.is_valid():
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=user_obj.id)
                wifi = Wifi(**wannabe_saved_data)
                try:
                    wifi.full_clean()
                    wifi.save()
                    return Response(WifiSerializer(wifi).data, status=status.HTTP_201_CREATED)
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
            wifi_id = request.data.get('wifi_id')
            try:
                wifi = Wifi.objects.get(pk=wifi_id, user_id=user_obj.id)
            except Wifi.DoesNotExist:
                return Response({"error": "Wifi not found"}, status=status.HTTP_404_NOT_FOUND)
            serializer = WifiSerializer(instance=wifi, data=request.data, partial=True)
            if serializer.is_valid():
                serializer.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            wifi_id = request.data.get('wifi_id') 
            try:
                wifi = Wifi.objects.get(pk=wifi_id, user_id=user_obj.id)
            except Wifi.DoesNotExist:
                return Response({"error": "Wifi not found"}, status=status.HTTP_404_NOT_FOUND)
            wifi.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)