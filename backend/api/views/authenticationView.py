from django.contrib.auth import authenticate, login, logout
from django.contrib.sessions.models import Session
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView
from django.shortcuts import redirect

class LoginView(APIView):
    
    def post(self, request):
        username = request.data.get('username') #request.POST['username']
        password = request.data.get('password') #request.POST['password']
        user = authenticate(request, username=username, password=password)
        if user is not None:
            login(request, user)
            # set user-specific data in the session
            # request.session['username'] = username
            # request.session.save()
            response = Response("Logged in", status=status.HTTP_200_OK)
            # print(response)
            # #import pdb; pdb.set_trace()
            # response.set_cookie('sessionid', request.session.session_key) 
            return response
        else:
            return Response("Invalid credentials", status=status.HTTP_401_UNAUTHORIZED)

class LogoutView(APIView):
    
    def get(self, request):
        if request.user.is_authenticated:
            logout(request)
            # clear the user's session data
            Session.objects.filter(session_key=request.session.session_key).delete()
            return Response("Logged out", status=status.HTTP_200_OK)
        else:
            return Response(status=status.HTTP_401_UNAUTHORIZED)