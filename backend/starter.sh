#!/bin/sh
nginx
python3 manage.py makemigrations --merge
gunicorn ipmaze.wsgi:application -w 4 --bind 0.0.0.0:5000