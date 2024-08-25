from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import UserProfileSerializer, Site
from api.models import User
from rest_framework import status

# WTF is this view for?

class UserProfileView(APIView):
    def post(self, request):
        if request.user.is_authenticated:
            serializer = UserProfileSerializer(data=request.data)
            if serializer.is_valid():
                user = User.objects.create_user(**serializer.validated_data)
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def delete(self, request):
        if request.user.is_authenticated:
            site_id = request.data.get('site_id') 
            try:
                site = Site.objects.get(pk=site_id, user_id=request.user.id)
            except Site.DoesNotExist:
                return Response({"error": "Site not found"}, status=status.HTTP_404_NOT_FOUND)
            site.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)