from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import SiteSerializer
from api.models import Site, User, ValidationError
from rest_framework import status

class SiteView(APIView):
    def get(self, request):
        if request.user.is_authenticated:
            sites = Site.objects.all().filter(user_id=request.user.id)
            serializer = SiteSerializer(sites, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def post(self, request):
        if request.user.is_authenticated:
            serializer = SiteSerializer(data=request.data)
            if serializer.is_valid():
                new_site = serializer.validated_data
                new_site['user_id'] = User.objects.get(pk=request.user.id)
                site = Site(**new_site)
                try:
                    site.full_clean()
                    site.save()
                    return Response(SiteSerializer(site).data, status=status.HTTP_201_CREATED)
                except ValidationError as e:
                    return Response(e.message_dict, status=status.HTTP_400_BAD_REQUEST)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def patch(self, request):
        if request.user.is_authenticated:
            site_id = request.data.get('site_id')
            try:
                site = Site.objects.get(pk=site_id, user_id=request.user.id)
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