from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import UserProfileSerializer, Site
from api.models import User
from rest_framework import status

class UserProfileView(APIView):
    def post(self, request):
        serializer = UserProfileSerializer(data=request.data)
        if serializer.is_valid():
            user = User.objects.create_user(**serializer.validated_data)
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
    
    def delete(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            site_id = request.data.get('site_id') 
            try:
                site = Site.objects.get(pk=site_id, user_id=user_obj.id)
            except Site.DoesNotExist:
                return Response({"error": "Site not found"}, status=status.HTTP_404_NOT_FOUND)
            site.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)