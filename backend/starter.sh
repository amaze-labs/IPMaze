#!/bin/sh
nginx
python3 manage.py makemigrations --merge
python3 manage.py migrate
gunicorn ipmaze.wsgi:application -w 4 --bind 0.0.0.0:5000