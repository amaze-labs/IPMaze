FROM node:lts AS build

WORKDIR /react-app-tmp
COPY frontend /react-app-tmp
RUN npm install
RUN npm run build
RUN mv build /react-app

FROM python:3.12-slim
RUN apt-get update && apt-get install -y nginx
COPY --from=build /react-app /usr/share/nginx/html
COPY nginx/ipmaze.conf /etc/nginx/conf.d/ipmaze.conf
WORKDIR /app
COPY backend /app
RUN pip install -r requirements.txt
RUN mkdir dbdata
RUN chmod +x starter.sh
LABEL org.opencontainers.image.source=https://github.com/IPMaze/IPMaze
CMD ["./starter.sh"]