from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import LabelSerializer
from api.models import Label
from rest_framework import status

class LabelView(APIView):
    def get(self, request):
        if request.user.is_authenticated:
            labels = Label.objects.all()
            serializer = LabelSerializer(labels, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def post(self, request):
        if request.user.is_authenticated:
            serializer = LabelSerializer(data=request.data)
            if serializer.is_valid():
                serializer.save()
                return Response(serializer.data, status=status.HTTP_201_CREATED)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def patch(self, request):
        if request.user.is_authenticated:
            label_id = request.data.get('label_id')
            try:
                label = Label.objects.get(pk=label_id)
            except Label.DoesNotExist:
                return Response({"error": "Label not found"}, status=status.HTTP_404_NOT_FOUND)
            serializer = LabelSerializer(instance=label, data=request.data, partial=True)
            if serializer.is_valid():
                serializer.save()
                return Response(serializer.data, status=status.HTTP_200_OK)
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)

    def delete(self, request):
        if request.user.is_authenticated:
            label_id = request.data.get('label_id') 
            try:
                label = Label.objects.get(pk=label_id)
            except Label.DoesNotExist:
                return Response({"error": "Label not found"}, status=status.HTTP_404_NOT_FOUND)
            label.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)