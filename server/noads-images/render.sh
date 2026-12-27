#!/bin/sh
# Renders the finished "Be right back" videos: the bouncing screen and the piano music, once,
# when the image is built. While a channel plays, pieces are only copied out of them.
# Usage: render.sh <folder with bounce0-7.png and piano.opus> <output folder> [seconds]
#
# The logo moves exactly 3 pixels per picture at 1080p60, so it never stutters by rounding.
# It crosses in 462 pictures and falls in 294: a perfect corner every 54 s, the first at 30 s.
set -eu
in=$1; out=$2; seconds=${3:-400}
mkdir -p "$out"
sweep() { echo "3*abs(mod(n+1434\\,$(($1 * 2)))-$1)"; }
hits='mod(floor((n+1434)/462)+floor((n+1434)/294)\,8)'
images='' stack=''
for i in 0 1 2 3 4 5 6 7; do images="$images -i $in/bounce$i.png"; stack="$stack[s$i]"; done
scale=''
for i in 0 1 2 3 4 5 6 7; do scale="$scale[$((i + 1)):v]scale=534:198,format=yuva444p[s$i];"; done
# All colours in one tall picture; each moment shows one of them.
filter="$scale${stack}vstack=8,loop=-1:1,fps=60,crop=534:198:0:'198*$hits'[logo];[0:v][logo]overlay=x='$(sweep 462)':y='$(sweep 294)':format=yuv444:shortest=1,split=4[a][b][c][d];"
filter="$filter[a]format=yuv420p[p1080f60];[b]fps=30,format=yuv420p[p1080f30];[c]scale=1280:720,format=yuv420p[p720f60];[d]fps=30,scale=1280:720,split[d1][d2];[d1]format=yuv420p[p720f30];[d2]scale=960:540,format=yuv420p[p540f30]"
video() { # name, pictures per second, level
  echo "-map [$1] -c:v libx264 -preset veryfast -crf 20 -maxrate 2500k -bufsize 2500k -profile:v high -level $3 -bf 0 -g $(($2 * 2)) -keyint_min $(($2 * 2)) -sc_threshold 0 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -t $seconds $out/$1.mp4"
}
# shellcheck disable=SC2046,SC2086
ffmpeg -v error -y -f lavfi -t "$seconds" -i color=black:s=1920x1080:r=60 $images -filter_complex "$filter" \
  $(video p1080f60 60 4.2) $(video p1080f30 30 4.0) $(video p720f60 60 3.2) $(video p720f30 30 3.1) $(video p540f30 30 3.1)
for rate in 48000 44100; do
  for channels in 1 2; do
    ffmpeg -v error -y -i "$in/piano.opus" -t "$seconds" -ar $rate -ac $channels -c:a aac -b:a $((channels * 80))k "$out/a$rate-$channels.m4a"
  done
done
