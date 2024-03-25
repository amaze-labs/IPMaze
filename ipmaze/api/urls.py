from django.urls import path

from api.views import *


# Wire up our API using automatic URL routing.
# Additionally, we include login URLs for the browsable API.
urlpatterns = [
    path('user', UserProfileView.as_view(), name='user'),
    path('site', SiteView.as_view(), name='site'),
    path('vlan', VlanView.as_view(), name='vlan'),
    path('wifi', WifiView.as_view(), name='wifi'),
    path('network', NetworkView.as_view(), name='network'),
    path('label', LabelView.as_view(), name='label'),
    path('host', HostView.as_view(), name='host'),
    path('interface', InterfaceView.as_view(), name='interface')
]