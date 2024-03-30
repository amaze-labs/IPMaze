from django.urls import path

from api.views import *

from rest_framework_swagger.views import get_swagger_view
schema_view = get_swagger_view(title='IPMaze API')

# Wire up our API using automatic URL routing.
# Additionally, we include login URLs for the browsable API.
urlpatterns = [
    path('user', userProfileView.UserProfileView.as_view(), name='user'),
    path('site', siteView.SiteView.as_view(), name='site'),
    path('vlan', vlanView.VlanView.as_view(), name='vlan'),
    path('wifi', wifiView.WifiView.as_view(), name='wifi'),
    path('network', networkView.NetworkView.as_view(), name='network'),
    path('label', labelView.LabelView.as_view(), name='label'),
    path('host', hostView.HostView.as_view(), name='host'),
    path('interface', interfaceView.InterfaceView.as_view(), name='interface'),
    path('login', authenticationView.LoginView.as_view(), name='login'),
    path('logout', authenticationView.LogoutView.as_view(), name='logout'),
    path('home', homeView.HomeView.as_view(), name='home')
]