from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework import status

class HomeView(APIView):
    
    # TODO Fix this
    def get(self, request):
        return Response("IPMAZE Home for logged in users", status=status.HTTP_200_OK)
        # if request.user.is_authenticated:
        #     return Response("IPMAZE Home for logged in users", status=status.HTTP_200_OK)
        # else:
        #     return Response("IPMAZE Home for logged out users", status=status.HTTP_418_IM_A_TEAPOT)