:mtrt &rtstart - G #2000 + q + out - #2 > #3ffffff & #94000000 ~ emit ;

:mtlabel #18 alloc !h G #2020 + q @h #10 + s @h G #2020 + s @h ;

:mtlink
 !h !o @h q !a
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
:mtjumpf #f8408660 emit #f9400400 emit #b5000040 emit mtjump ;
:mtjumpt #f8408660 emit #f9400400 emit #b4000040 emit mtjump ;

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
 #d10003ff emit #f90003fe emit
 ( @n [ @n #1 - !n #f8408660 emit @n #1 + #a < #f90003e0 ~ emit #1 | #0 ] )
;

:mtleave G #2010 + q mtjump ;

:mtframe
 !n #1fd @n L [ #202 fail ]
 @n #2 + #1 > #e < !z
 G #2010 + q mtplace
 #f94003fe emit @z #910003ff ~ emit #d65f03c0 emit
 @z #d10003ff ~ G #2018 + q v
;

:mtget #1 + #a < #f94003e0 ~ emit #f81f8e60 emit ;
:mtset #f8408660 emit #1 + #a < #f90003e0 ~ emit ;
:mtref #1 + #d < #910003e0 ~ emit #f81f8e60 emit ;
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
