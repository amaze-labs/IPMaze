from django.shortcuts import render

from django.urls import re_path
from rest_framework_swagger.views import get_swagger_view

from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.schemas import SchemaGenerator
from rest_framework.views import APIView
from rest_framework_swagger import renderers
from api.models import Network

schema_view = get_swagger_view(title='IPMaze API')

class NetworkView(APIView):

    def get(self, request):

        asd = Network(subnet="asd", vlan_id="asdasdasd")
        asd.save()

        pippo = list(Network.objects.filter(subnet="asd"))[0]

        return Response(str(pippo.__dict__))