from django.urls import include, path

from api.views import NetworkView


# Wire up our API using automatic URL routing.
# Additionally, we include login URLs for the browsable API.
urlpatterns = [
    path('network/', NetworkView.as_view(), name='network'),
]