from django.shortcuts import render

from django.urls import re_path
from rest_framework_swagger.views import get_swagger_view

from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.schemas import SchemaGenerator
from rest_framework.views import APIView
from rest_framework_swagger import renderers
from api.models import *

schema_view = get_swagger_view(title='IPMaze API')

class NetworkView(APIView):

    def get(self, request):
        # asd = Network(subnet="asd", vlan_id="asdasdasd")
        # asd.save()

        #pippo = list(Network.objects.filter(subnet="Asdone"))[0]

        if not (Site.objects.all().exists()):
            site1 = Site(name="Alaska", description="Alaskan Lab", latitude="-59.88827", longitude="92.68291")
            site1.save()
            site2 = Site(name="Hawaii", description="Hawaian Lab", latitude="20.05054", longitude="-157.73446")
            site2.save()

        test = list(Site.objects.filter(name="Hawaii"))[0]

        return Response(str(test.__dict__))