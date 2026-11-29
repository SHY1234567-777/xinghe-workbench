FROM nginx:1.27-alpine

ENV TZ=Asia/Shanghai

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY xinghe-workbench/index.html /srv/www/index.html
COPY xinghe-workbench/manifest.json /srv/www/manifest.json
COPY xinghe-workbench/sw.js /srv/www/sw.js
COPY xinghe-workbench/icons /srv/www/icons

EXPOSE 80
