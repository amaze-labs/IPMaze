from django.shortcuts import render

from django.urls import re_path
from rest_framework_swagger.views import get_swagger_view

from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.schemas import SchemaGenerator
from rest_framework.views import APIView
from rest_framework_swagger import renderers

schema_view = get_swagger_view(title='IPMaze API')

class NetworkView(APIView):

    def get(self, request):

        return Response("Ciao")