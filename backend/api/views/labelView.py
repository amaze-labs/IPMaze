from rest_framework.response import Response
from rest_framework.views import APIView
from api.serializers import LabelSerializer
from api.models import Label, User, ValidationError
from rest_framework import status

class LabelView(APIView):
    def get(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            labels = Label.objects.all().filter(user_id=user_obj.id)
            serializer = LabelSerializer(labels, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)
    
    def post(self, request):
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            serializer = LabelSerializer(data=request.data)
            if serializer.is_valid():
                wannabe_saved_data = serializer.validated_data
                wannabe_saved_data['user_id'] = User.objects.get(pk=user_obj.id)
                label = Label(**wannabe_saved_data)
                try:
                    label.full_clean()
                    label.save()
                    return Response(LabelSerializer(label).data, status=status.HTTP_201_CREATED)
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
            label_id = request.data.get('label_id')
            try:
                label = Label.objects.get(pk=label_id, user_id=user_obj.id)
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
        username = request.GET.get('user')
        user_exists = User.objects.filter(username=username).exists()
        user_obj = User.objects.get(username=username)
        if user_exists:
            label_id = request.data.get('label_id') 
            try:
                label = Label.objects.get(pk=label_id, user_id=user_obj.id)
            except Label.DoesNotExist:
                return Response({"error": "Label not found"}, status=status.HTTP_404_NOT_FOUND)
            label.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)