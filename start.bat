@echo off
cd /d %~dp0
title AutoDL Radar
echo Starting AutoDL Radar... http://127.0.0.1:8920
python run.py %*
pause
