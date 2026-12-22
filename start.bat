@echo off
cd /d %~dp0
title GPU Radar
echo Starting GPU Radar... http://127.0.0.1:8920
python run.py %*
pause
