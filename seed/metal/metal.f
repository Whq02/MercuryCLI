:mtrt &rtstart - G #2000 + q + out - #2 > #3ffffff & #94000000 ~ emit ;

:mtlabel #18 alloc !h G #2020 + q @h #10 + s @h G #2020 + s @h ;

:mtlink
 !h !o @h #0 = [ #203 fail ] @h q !a
 @a [ @a out - #2 > #3ffffff & @o ~ emit R ]
 @h #8 + q !p out @h #8 + s
 @p [ out @p - #2 > @o ~ emit | @o emit ]
;

:mtplace
 !h @h q [ #200 fail ]
 out @h s @h #8 + q !p #0 @h #8 + s
 (
  @p [
   @p w !i @i #fc000000 & out @p - #2 > ~ @p v
   @i #3ffffff & !d
   @d [ @p @d #2 < - !p | #0 !p ]
   #1
  | #0 ]
 )
;

:mtjump #14000000 X mtlink ;
:mtcall #94000000 X mtlink ;
:mtjumpf #f8408660 emit #b4000060 emit #f9400400 emit #b5000040 emit mtjump ;
:mtjumpt #f8408660 emit #b4000080 emit #f9400400 emit #b4000040 emit mtjump ;

:mtentry G #2008 + q ;

:mtbegin
 out #54 + G #2000 + s mtlabel G #2008 + s
 #2a0003f5 emit #aa0103f6 emit #d2800000 emit #d2a42001 emit
 #d2800062 emit #d2820043 emit #92800004 emit #d2800005 emit
 #d28018b0 emit #d4001001 emit #54000122 emit #aa0003f4 emit
 #d2a42001 emit #8b010013 emit #f9040295 emit #f9040696 emit
 &rtargs mtrt mtentry mtcall &rtexit mtrt
 #d2800030 emit #d4001001 emit
 &rtstart !p ( @p w emit @p #4 + !p @p &rtend L )
;

:mtend
 G #2020 + q !h
 ( @h [ @h #8 + q [ #201 fail ] @h #10 + q !h #1 | #0 ] )
;

:mtenter
 !n mtlabel G #2010 + s out G #2018 + s
 #d10003ff emit #d14003ff emit #f90003fe emit
 ( @n [ @n #1 - !n #f8408660 emit @n #1 + #a < #f90003e0 ~ emit #1 | #0 ] )
;

:mtleave G #2010 + q mtjump ;

:mtframe
 !n #fff @n L [ #202 fail ]
 @n #2 + #1 > #4 < !z @z #ff0 & #a < !l @z #c > #a < !h
 G #2010 + q mtplace
 #f94003fe emit @l #910003ff ~ emit @h #914003ff ~ emit #d65f03c0 emit
 G #2018 + q !p @l #d10003ff ~ @p v @h #d14003ff ~ @p #4 + v
;

:mtget #1 + #a < #f94003e0 ~ emit #f81f8e60 emit ;
:mtset #f8408660 emit #1 + #a < #f90003e0 ~ emit ;
:mtref
 #1 + #3 < !o @o #fff & #a < #910003e0 ~ emit
 @o #c > !h @h [ @h #a < #91400000 ~ emit ]
 #f81f8e60 emit
;
:mtload #f9400260 emit #f9400000 emit #f9000260 emit ;
:mtstore #a8c10261 emit #f9000001 emit ;
:mtdrop #91002273 emit ;
:mtdup #f9400260 emit #f81f8e60 emit ;
:mtswap #a9400660 emit #a9000261 emit ;

:mtlit
 !n @n #ffff & #5 < #d2800000 ~ emit
 @n #10 > #ffff & !c @c [ @c #5 < #f2a00000 ~ emit ]
 @n #20 > #ffff & !c @c [ @c #5 < #f2c00000 ~ emit ]
 @n #30 > !c @c [ @c #5 < #f2e00000 ~ emit ]
 #f81f8e60 emit
;

:mtint mtlit &rtint mtrt ;
:mtbool mtlit &rtbool mtrt ;

:mtstr
 !n !p #10000040 emit @n #3 + #2 > #1 + #14000000 ~ emit
 #0 !i ( @i @n L [ @p @i + b put @i #1 + !i #1 | #0 ] )
 ( out #3 & [ #0 put #1 | #0 ] )
 #f81f8e60 emit @n mtlit &rtstring mtrt
;

:mtprec
 !u
 @u #7c7c = [ #1 R ]
 @u #2626 = [ #2 R ]
 @u #7c = [ #3 R ]
 @u #5e = [ #4 R ]
 @u #26 = [ #5 R ]
 @u #3d3d = @u #3d21 = ~ [ #6 R ]
 @u #3c = @u #3d3c = ~ @u #3e = ~ @u #3d3e = ~ [ #7 R ]
 @u #3c3c = @u #3e3e = ~ [ #8 R ]
 @u #2b = @u #2d = ~ [ #9 R ]
 @u #2a = @u #2f = ~ @u #25 = ~ [ #a R ]
 #0
;

:mtop
 !u
 @u #7c = [ &rtor mtrt R ]
 @u #5e = [ &rtxor mtrt R ]
 @u #26 = [ &rtand mtrt R ]
 @u #3d3d = [ &rteq mtrt R ]
 @u #3d21 = [ &rtne mtrt R ]
 @u #3c = [ &rtlt mtrt R ]
 @u #3d3c = [ &rtle mtrt R ]
 @u #3e = [ &rtgt mtrt R ]
 @u #3d3e = [ &rtge mtrt R ]
 @u #3c3c = [ &rtshl mtrt R ]
 @u #3e3e = [ &rtshr mtrt R ]
 @u #2b = [ &rtadd mtrt R ]
 @u #2d = [ &rtsub mtrt R ]
 @u #2a = [ &rtmul mtrt R ]
 @u #2f = [ site &rtdiv mtrt R ]
 site &rtmod mtrt
;

:mtbinary
 !m primary
 (
  op !u @u mtprec !p
  @p #0 = @p @m L ~ [ R ]
  next
  @u #2626 = [
   mtlabel !h mtdup @h mtjumpf mtdrop @p #1 + mtbinary @h mtplace
  | @u #7c7c = [
   mtlabel !h mtdup @h mtjumpt mtdrop @p #1 + mtbinary @h mtplace
  |
   @p #1 + mtbinary @u mtop
  ] ]
  #1
 )
;

:expr
 #1 mtbinary
 #3f take [
  mtlabel !a mtlabel !b
  @a mtjumpf expr #3a expect @b mtjump @a mtplace expr @b mtplace
 ]
;
